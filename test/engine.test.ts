import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { advance, approve, reject, resume } from "../src/engine.ts";
import type { LlmTool } from "../src/llm.ts";
import {
  acceptance, approved, blocked, checkedRepo, confirmed, delivery, design, harness, nothing, plan, smallPlan, testCommand, write, type Harness,
} from "./helpers.ts";

const jiraConfig = { transitions: { start: "In Progress", review: "In Review" } };
const both = "hello hi-there\n";
const oneStory = { files: acceptance.files.slice(0, 1) };

/** Approves until the review waits, or the run fails. */
async function toReview(h: Harness) {
  await advance(h.context);
  while (h.context.state.stage !== "review") await approve(h.context);
}

test("goes from a Jira epic to a pull request, stopping at each gate", async () => {
  const h = await harness({
    jiraKey: "DEMO-1",
    files: checkedRepo,
    config: { testCommand, jira: jiraConfig },
    responses: [plan, design, acceptance, write("greet.txt", "hello\n"), write("greet.txt", both), approved, delivery],
  });
  const { state } = h.context;

  await advance(h.context);
  assert.deepEqual([state.stage, state.status], ["plan", "awaiting_approval"]);
  assert.equal(h.jira.created.length, 0, "nothing reaches Jira before the plan is approved");

  await approve(h.context);
  assert.deepEqual([state.stage, state.status], ["design", "awaiting_approval"]);
  assert.deepEqual(h.jira.created.map(({ level, parentKey, projectKey }) => [level, parentKey, projectKey]), [
    ["standard", "DEMO-1", "DEMO"],
    ["standard", "DEMO-1", "DEMO"],
  ]);
  assert.equal(h.git("branch", "--show-current"), "main");

  await approve(h.context);
  assert.deepEqual([state.stage, state.status], ["review", "awaiting_approval"]);
  assert.equal(state.test?.status, "passed");
  assert.equal(h.pullRequests.length, 0, "nothing is pushed before the review is approved");
  assert.deepEqual(state.acceptance?.files.map(({ confirmed }) => confirmed), [true, true]);
  assert.equal(h.git("show", "HEAD:story1.check"), acceptance.files[0]?.content.trim(), "the reviewer finds the tests in the branch");

  await approve(h.context);
  assert.equal(state.status, "done");
  const [pullRequest] = h.pullRequests;
  assert.equal(pullRequest?.base, "main");
  assert.match(pullRequest?.branch ?? "", /^DEMO-1-add-a-greeting-/);
  assert.equal(pullRequest?.title, "DEMO-1: Add a greeting");
  assert.match(pullRequest?.body ?? "", /2 of them were seen to fail before the change/);
  assert.deepEqual(h.jira.moves, ["In Progress", "In Review"]);
  assert.equal(h.jira.comments.length, 1);
  assert.equal(h.git("branch", "--show-current"), "main", "the working tree is handed back");
  assert.deepEqual(h.saved(), JSON.parse(JSON.stringify(state)));
});

test("small work skips the design and the sub-issues, unless the approver asks for them", async () => {
  const quick = await harness({ jiraKey: "DEMO-1", responses: [smallPlan, write("greet.txt", "hello\n"), approved] });
  await advance(quick.context);
  assert.match(readFileSync(path.join(quick.store.directory(quick.context.state.id), "plan.md"), "utf8"), /quick mode/);
  await approve(quick.context);
  assert.equal(quick.context.state.stage, "review");
  assert.equal(quick.context.state.design, undefined);
  assert.equal(quick.jira.created.length, 0);

  const full = await harness({ responses: [smallPlan, design] });
  await advance(full.context);
  await approve(full.context, "full");
  assert.equal(full.context.state.stage, "design");
  await assert.rejects(approve(full.context, "quick"), /mode can only be changed/);
  assert.equal(full.context.state.status, "awaiting_approval");
});

test("the step that writes code never gets to see the acceptance tests", async () => {
  const probe = async (tools: LlmTool[]) => {
    const call = (name: string, input: unknown) => tools.find((tool) => tool.name === name)!.run(input);
    assert.doesNotMatch(await call("list_files", {}), /story1/);
    assert.doesNotMatch(await call("search", { pattern: "secret" }), /secret/);
    await assert.rejects(call("read_file", { path: "story1.check" }), /No such file/);
    return write("greet.txt", "hello hi-there again\n");
  };
  const h = await harness({
    files: checkedRepo,
    config: { testCommand },
    responses: [
      plan, design, acceptance, write("greet.txt", "wrong\n"),
      { verdict: "code_is_wrong", explanation: "It must say hello, but does not", files: [] },
      write("greet.txt", "hello\n"), write("greet.txt", both), approved, probe, approved,
    ],
  });
  await toReview(h);
  await reject(h.context, "Say it again");
  const coding = h.prompts.filter(({ label }) => /Implementing|Fixing|Addressing/.test(label));
  assert.equal(coding.length, 4);
  for (const { prompt } of coding) assert.doesNotMatch(prompt, /secret-|FAILED story/);
  assert.match(coding[1]?.prompt ?? "", /It must say hello, but does not/);
});

test("code may not touch the acceptance tests, and is told so", async () => {
  const h = await harness({
    files: checkedRepo,
    config: { testCommand },
    responses: [smallPlan, oneStory, write("story1.check", "true\n"), write("greet.txt", "hello\n"), approved],
  });
  await toReview(h);
  assert.match(h.prompts[3]?.prompt ?? "", /reserved for the acceptance tests/);
  assert.equal(h.context.state.acceptance?.files[0]?.content, oneStory.files[0]?.content);
});

test("acceptance tests that already pass are sent back, then reported as unconfirmed", async () => {
  const vacuous = { files: [{ story: 1, path: "story1.check", content: "true\n" }] };
  const h = await harness({
    files: checkedRepo,
    config: { testCommand },
    responses: [smallPlan, vacuous, vacuous, write("greet.txt", "hello\n"), approved],
  });
  await toReview(h);
  assert.match(h.prompts[2]?.prompt ?? "", /passes with these files even though nothing is implemented/);
  assert.equal(h.context.state.acceptance?.files[0]?.confirmed, false);
});

test("wrong acceptance tests can be corrected, which the human is told", async () => {
  const h = await harness({
    files: checkedRepo,
    config: { testCommand },
    responses: [
      smallPlan,
      { files: [{ story: 1, path: "story1.check", content: "grep -q HELLO greet.txt\n" }] },
      write("greet.txt", "hello\n"),
      { verdict: "tests_are_wrong", explanation: "The plan does not ask for capitals", files: oneStory.files },
      approved, delivery,
    ],
  });
  await toReview(h);
  await approve(h.context);
  assert.match(h.pullRequests[0]?.body ?? "", /Check this:\*\* the acceptance tests were corrected afterwards. The plan does not ask for capitals/);
});

test("a human's correction to a committed acceptance test is kept", async () => {
  const h = await harness({
    files: checkedRepo,
    config: { testCommand },
    responses: [smallPlan, oneStory, write("greet.txt", "hello\n"), approved, delivery],
  });
  await toReview(h);
  writeFileSync(path.join(h.root, "story1.check"), "grep -q hello greet.txt # by hand\n");
  h.git("commit", "-qam", "Human edit");
  await approve(h.context);
  assert.match(h.git("show", `${h.context.state.branch}:story1.check`), /by hand/);
  assert.match(h.context.state.acceptance?.files[0]?.content ?? "", /by hand/);
});

test("works without Jira, and says when tests were not run", async () => {
  const h = await harness({ responses: [plan, design, write("greet.txt", "hello\n"), nothing, approved, delivery] });
  await toReview(h);
  await approve(h.context);
  assert.equal(h.context.state.status, "done");
  assert.match(h.pullRequests[0]?.body ?? "", /Tests were not run/);
  assert.equal(h.jira.created.length, 0);
});

test("a run from a brief creates an epic when a project is configured", async () => {
  const h = await harness({ config: { jira: { projectKey: "DEMO" } }, responses: [plan, design] });
  await advance(h.context);
  await approve(h.context);
  assert.deepEqual(h.jira.created.map(({ level }) => level), ["epic", "standard", "standard"]);
  assert.equal(h.jira.created[1]?.parentKey, "DEMO-101");
});

test("a retry after a Jira failure does not duplicate issues", async () => {
  const h = await harness({ jiraKey: "DEMO-1", responses: [plan, design] });
  h.jira.failCreateAt = 1;
  await advance(h.context);
  await assert.rejects(approve(h.context), /Jira is down/);
  assert.equal(h.saved().status, "failed");
  await resume(h.context);
  assert.deepEqual(h.jira.created.map(({ summary }) => summary), ["Greet by name", "Handle no name"]);
});

test("a standard issue gets sub-tasks and a sub-task gets none", async () => {
  for (const [hierarchyLevel, expected] of [[0, ["subtask", "subtask"]], [-1, []]] as const) {
    const h = await harness({ jiraKey: "DEMO-1", responses: [plan, design] });
    h.jira.hierarchyLevel = hierarchyLevel;
    await advance(h.context);
    await approve(h.context);
    assert.deepEqual(h.jira.created.map(({ level }) => level), expected);
  }
});

test("rejecting repeats the stage with the feedback, once", async () => {
  const h = await harness({ responses: [plan, { ...plan, title: "Better" }, design] });
  await advance(h.context);
  await reject(h.context, "Too vague");
  assert.equal(h.context.state.plan?.title, "Better");
  assert.deepEqual([h.context.state.stage, h.context.state.status], ["plan", "awaiting_approval"]);
  assert.match(h.prompts[1]?.prompt ?? "", /Too vague/);
  await approve(h.context);
  assert.doesNotMatch(h.prompts.at(-1)?.prompt ?? "", /Too vague/);
});

test("ordinary test failures are fed back until they pass, and stories already built are not rebuilt", async () => {
  const breaking = { summary: "Break", changes: [...write("greet.txt", both).changes, ...write("unit.check", "echo unit-output; false\n").changes] };
  const h = await harness({
    files: checkedRepo,
    config: { testCommand, maxFixAttempts: 0 },
    responses: [plan, design, acceptance, write("greet.txt", "hello\n"), breaking],
  });
  await advance(h.context);
  await approve(h.context);
  await assert.rejects(approve(h.context), /still fail after 0 fix attempts[\s\S]*unit-output/);
  assert.deepEqual(h.saved().progress, { story: 1, coded: true });

  h.context.config.maxFixAttempts = 1;
  h.respond(write("unit.check", "true\n"), approved);
  await resume(h.context, "The unit check is wrong");
  assert.equal(h.context.state.stage, "review");
  const fix = h.prompts.at(-2);
  assert.match(fix?.label ?? "", /Fixing tests/);
  assert.match(fix?.prompt ?? "", /unit-output[\s\S]*The unit check is wrong/);
});

test("blocking findings are fixed and reviewed again, up to the limit", async () => {
  const h = await harness({
    files: checkedRepo,
    config: { testCommand, maxReviewRounds: 2 },
    responses: [smallPlan, oneStory, write("greet.txt", "hello\n"), blocked, confirmed, write("greet.txt", "hello!\n"), blocked, confirmed],
  });
  await toReview(h);
  assert.deepEqual([h.context.state.stage, h.context.state.status], ["review", "awaiting_approval"]);
  assert.equal(h.context.state.review?.findings.length, 1, "what remains is left for the human to see");
});

test("changed existing tests are pointed out", async () => {
  const h = await harness({
    files: { "greet.test.txt": "old\n", "more.test.txt": "kept\n" },
    responses: [smallPlan, async (tools: LlmTool[]) => {
      await tools.find(({ name }) => name === "read_file")!.run({ path: "greet.test.txt" });
      const addition = { path: "more.test.txt", action: "edit", content: "", edits: [{ oldText: "kept\n", newText: "kept\nadded\n" }] };
      return { summary: "Change tests", changes: [...write("greet.test.txt", "new\n").changes, addition] };
    }, approved, delivery],
  });
  await toReview(h);
  await approve(h.context);
  assert.deepEqual(h.context.state.changedTests, ["greet.test.txt"], "adding tests is not suspicious");
  assert.match(h.pullRequests[0]?.body ?? "", /existing test `greet.test.txt` had lines changed or removed/);
});

test("review rework that breaks the tests can never be delivered by resuming", async () => {
  const h = await harness({
    files: checkedRepo,
    config: { testCommand, maxFixAttempts: 0 },
    responses: [smallPlan, oneStory, write("greet.txt", "hello\n"), approved, write("greet.txt", "broken\n")],
  });
  await toReview(h);
  await assert.rejects(reject(h.context, "Change it"), /still fail/);
  await assert.rejects(resume(h.context), /still fail/);
  assert.equal(h.pullRequests.length, 0);
});

test("a human commit made during review is tested before delivery", async () => {
  const h = await harness({
    files: checkedRepo,
    config: { testCommand },
    responses: [smallPlan, oneStory, write("greet.txt", "hello\n"), approved, delivery],
  });
  await toReview(h);
  writeFileSync(path.join(h.root, "greet.txt"), "broken\n");
  await assert.rejects(approve(h.context), /uncommitted changes/);
  h.git("commit", "-qam", "Human edit");
  await assert.rejects(resume(h.context), /Tests fail on the latest commit/);
  assert.equal(h.pullRequests.length, 0);
});

test("a file the model has not read cannot be replaced, and is not lost", async () => {
  const h = await harness({
    files: { "README.md": "# Demo\n", "notes.txt": "precious\n" },
    responses: [
      smallPlan, write("notes.txt", "gone\n"),
      { summary: "Extend", changes: [{ path: "notes.txt", action: "edit", content: "", edits: [{ oldText: "precious", newText: "precious and more" }] }] },
      approved,
    ],
  });
  await toReview(h);
  assert.match(h.prompts[2]?.prompt ?? "", /have not read it in full/);
  assert.equal(h.git("show", "HEAD:notes.txt"), "precious and more");
});

test("refuses to start work over uncommitted changes", async () => {
  const h = await harness({ responses: [smallPlan] });
  await advance(h.context);
  writeFileSync(path.join(h.root, "README.md"), "my edit\n");
  await assert.rejects(approve(h.context), /uncommitted changes/);
  assert.equal(readFileSync(path.join(h.root, "README.md"), "utf8"), "my edit\n");
  assert.equal(existsSync(path.join(h.root, "greet.txt")), false);
});

test("a second run starts from the base branch, not from the first run's work", async () => {
  const h = await harness({ responses: [smallPlan, write("greet.txt", "hello\n"), approved, smallPlan, write("other.txt", "x\n"), approved] });
  await toReview(h);
  const second = h.contextFor(h.store.create({ brief: "Another", baseBranch: "main" }));
  await advance(second);
  await approve(second);
  assert.equal(h.git("diff", "--name-only", "main...HEAD"), "other.txt");
});

test("approve and resume reject runs in the wrong status", async () => {
  const h = await harness({ responses: [new Error("overloaded"), plan] });
  await assert.rejects(advance(h.context), /overloaded/);
  await assert.rejects(approve(h.context), /not awaiting approval/);
  await resume(h.context);
  await assert.rejects(resume(h.context), /waiting for approval/);
});
