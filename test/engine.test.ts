import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { advance, approve, reject, resume } from "../src/engine.ts";
import { approved, blocked, delivery, design, harness, plan, write } from "./helpers.ts";

const selection = { paths: ["README.md", "not/in/listing"] };
const testCommand = "grep -q hello greet.txt";
const jiraConfig = { transitions: { start: "In Progress", review: "In Review" } };

test("goes from a Jira epic to a pull request, stopping at each gate", async () => {
  const h = await harness({
    jiraKey: "DEMO-1",
    config: { testCommand, jira: jiraConfig },
    responses: [plan, selection, design, write("greet.txt", "hello\n"), approved, delivery],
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
  assert.deepEqual(state.contextFiles, ["README.md"], "files that do not exist are not selected");
  assert.equal(execFileSync("git", ["branch", "--show-current"], { cwd: h.root, encoding: "utf8" }).trim(), "main");

  await approve(h.context);
  assert.deepEqual([state.stage, state.status], ["review", "awaiting_approval"]);
  assert.equal(state.test?.status, "passed");
  assert.equal(h.pullRequests.length, 0, "nothing is pushed before the review is approved");

  await approve(h.context);
  assert.equal(state.status, "done");
  const [pullRequest] = h.pullRequests;
  assert.equal(pullRequest?.base, "main");
  assert.match(pullRequest?.branch ?? "", /^DEMO-1-add-a-greeting-/);
  assert.equal(pullRequest?.title, "DEMO-1: Add a greeting");
  assert.deepEqual(h.jira.moves, ["In Progress", "In Review"]);
  assert.equal(h.jira.comments.length, 1);
  assert.deepEqual(h.saved(), state);
});

test("works without Jira, and says when tests were not run", async () => {
  const h = await harness({ responses: [plan, selection, design, write("greet.txt", "hello\n"), approved, delivery] });
  await advance(h.context);
  await approve(h.context);
  await approve(h.context);
  await approve(h.context);
  assert.equal(h.context.state.status, "done");
  assert.match(h.pullRequests[0]?.body ?? "", /Not run: no `testCommand`/);
  assert.equal(h.jira.created.length, 0);
});

test("a run from a brief creates an epic when a project is configured", async () => {
  const h = await harness({ config: { jira: { projectKey: "DEMO" } }, responses: [plan, selection, design] });
  await advance(h.context);
  await approve(h.context);
  assert.deepEqual(h.jira.created.map(({ level }) => level), ["epic", "standard", "standard"]);
  assert.equal(h.jira.created[1]?.parentKey, "DEMO-101");
});

test("a retry after a Jira failure does not duplicate issues", async () => {
  const h = await harness({ jiraKey: "DEMO-1", responses: [plan, selection, design] });
  h.jira.failCreateAt = 1;
  await advance(h.context);
  await assert.rejects(approve(h.context), /Jira is down/);
  assert.equal(h.saved().status, "failed");
  await resume(h.context);
  assert.deepEqual(h.jira.created.map(({ summary }) => summary), ["Greet by name", "Handle no name"]);
});

test("a standard issue gets sub-tasks and a sub-task gets none", async () => {
  for (const [hierarchyLevel, expected] of [[0, ["subtask", "subtask"]], [-1, []]] as const) {
    const h = await harness({ jiraKey: "DEMO-1", responses: [plan, selection, design] });
    h.jira.hierarchyLevel = hierarchyLevel;
    await advance(h.context);
    await approve(h.context);
    assert.deepEqual(h.jira.created.map(({ level }) => level), expected);
  }
});

test("rejecting repeats the stage with the feedback, once", async () => {
  const h = await harness({ responses: [plan, { ...plan, title: "Better" }, selection, design] });
  await advance(h.context);
  await reject(h.context, "Too vague");
  assert.equal(h.context.state.plan?.title, "Better");
  assert.deepEqual([h.context.state.stage, h.context.state.status], ["plan", "awaiting_approval"]);
  assert.match(h.prompts[1]?.prompt ?? "", /Too vague/);
  await approve(h.context);
  assert.doesNotMatch(h.prompts.at(-1)?.prompt ?? "", /Too vague/);
});

test("failing tests are fed back to the model until they pass", async () => {
  const h = await harness({
    config: { testCommand: "cat greet.txt; grep -q hello greet.txt" },
    responses: [plan, selection, design, write("greet.txt", "wrong-output\n"), write("greet.txt", "hello\n"), approved],
  });
  await advance(h.context);
  await approve(h.context);
  await approve(h.context);
  assert.equal(h.context.state.test?.status, "passed");
  assert.match(h.prompts[4]?.prompt ?? "", /<test_output>\nwrong-output/);
});

test("gives up after maxFixAttempts", async () => {
  const h = await harness({
    config: { testCommand, maxFixAttempts: 1 },
    responses: [plan, selection, design, write("greet.txt", "bad\n"), write("greet.txt", "worse\n")],
  });
  await advance(h.context);
  await approve(h.context);
  await assert.rejects(approve(h.context), /still fail after 1 fix attempts/);
  assert.deepEqual([h.saved().stage, h.saved().status], ["test", "failed"]);
});

test("blocking findings are fixed and reviewed again, up to the limit", async () => {
  const h = await harness({
    config: { testCommand, maxReviewRounds: 2 },
    responses: [plan, selection, design, write("greet.txt", "hello\n"), blocked, write("greet.txt", "hello!\n"), blocked],
  });
  await advance(h.context);
  await approve(h.context);
  await approve(h.context);
  assert.deepEqual([h.context.state.stage, h.context.state.status], ["review", "awaiting_approval"]);
  assert.equal(h.context.state.review?.findings.length, 1, "what remains is left for the human to see");
});

test("review rework that breaks the tests can never be delivered by resuming", async () => {
  const h = await harness({
    config: { testCommand, maxFixAttempts: 0 },
    responses: [plan, selection, design, write("greet.txt", "hello\n"), approved, write("greet.txt", "broken\n")],
  });
  await advance(h.context);
  await approve(h.context);
  await approve(h.context);
  await assert.rejects(reject(h.context, "Change it"), /still fail/);
  await assert.rejects(resume(h.context), /still fail/);
  assert.equal(h.pullRequests.length, 0);
});

test("a human commit made during review is tested before delivery", async () => {
  const h = await harness({
    config: { testCommand },
    responses: [plan, selection, design, write("greet.txt", "hello\n"), approved, delivery],
  });
  await advance(h.context);
  await approve(h.context);
  await approve(h.context);
  writeFileSync(path.join(h.root, "greet.txt"), "broken\n");
  await assert.rejects(approve(h.context), /uncommitted changes/);
  execFileSync("git", ["commit", "-qam", "Human edit"], { cwd: h.root });
  await assert.rejects(resume(h.context), /Tests fail on the latest commit/);
  assert.equal(h.pullRequests.length, 0);
});

test("a file the model has not read is shown to it before it may be replaced", async () => {
  const h = await harness({
    files: { "README.md": "# Demo\n", "notes.txt": "precious\n" },
    responses: [plan, selection, design, write("notes.txt", "gone\n"), write("notes.txt", "precious\nmore\n"), approved],
  });
  await advance(h.context);
  await approve(h.context);
  await approve(h.context);
  assert.match(h.prompts[4]?.prompt ?? "", /precious/);
  assert.equal(readFileSync(path.join(h.root, "notes.txt"), "utf8"), "precious\nmore\n");
});

test("refuses to start work over uncommitted changes", async () => {
  const h = await harness({ responses: [plan, selection, design] });
  await advance(h.context);
  await approve(h.context);
  writeFileSync(path.join(h.root, "README.md"), "my edit\n");
  await assert.rejects(approve(h.context), /uncommitted changes/);
  assert.equal(readFileSync(path.join(h.root, "README.md"), "utf8"), "my edit\n");
  assert.equal(existsSync(path.join(h.root, "greet.txt")), false);
});

test("approve and resume reject runs in the wrong status", async () => {
  const h = await harness({ responses: [new Error("overloaded"), plan] });
  await assert.rejects(advance(h.context), /overloaded/);
  await assert.rejects(approve(h.context), /not awaiting approval/);
  await resume(h.context);
  await assert.rejects(resume(h.context), /waiting for approval/);
});
