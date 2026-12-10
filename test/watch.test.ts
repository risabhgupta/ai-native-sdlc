import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseConfig } from "../src/config.ts";
import { advance, approve } from "../src/engine.ts";
import { followUp } from "../src/followup.ts";
import { assertWatchable, tick, type Watcher } from "../src/watch.ts";
import { approved, delivery, design, harness, plan, smallPlan, write, type Harness } from "./helpers.ts";

const config = {
  jira: { projectKey: "DEMO", approvers: ["boss"], intakeLabel: "ai", maxOpenRuns: 1, transitions: { done: "Done" } },
};

function watch(h: Harness): Watcher & { lines: string[] } {
  const lines: string[] = [];
  return {
    config: h.context.config, store: h.store, workspace: h.context.workspace, jira: h.jira, baseBranch: "main",
    contextFor: h.contextFor, log: (line) => lines.push(line), lines,
  };
}

test("a run is driven from Jira comments alone", async () => {
  const h = await harness({ jiraKey: "DEMO-1", config, responses: [smallPlan] });
  const watcher = watch(h);
  h.jira.say("boss", "/sdlc approve");
  await tick(watcher);
  assert.match(h.jira.comments[1]?.text ?? "", /Plan: Add a greeting[\s\S]*\/sdlc approve/);
  await tick(watcher);
  assert.equal(h.saved().stage, "plan", "an approval given before the question does not count");
  assert.equal(h.jira.comments.length, 2, "the question is asked once");

  h.respond({ ...smallPlan, title: "Shorter" });
  h.jira.say("boss", "/sdlc reject Shorter please");
  await tick(watcher);
  assert.match(h.prompts[1]?.prompt ?? "", /Shorter please/);
  assert.match(h.jira.comments.at(-1)?.text ?? "", /Plan: Shorter/, "the revised plan needs its own approval");
  await tick(watcher);
  assert.equal(h.saved().stage, "plan");

  h.respond(write("greet.txt", "hello\n"), approved, delivery);
  h.jira.say("boss", "/sdlc approve");
  await tick(watcher);
  assert.equal(h.saved().stage, "review");
  h.jira.say("boss", "/SDLC Approve");
  await tick(watcher);
  assert.equal(h.saved().status, "done");
  assert.match(h.jira.comments.at(-1)?.text ?? "", /Pull request ready/);

  h.context.codeHost.inspect = async () => h.pullRequestStatus;
  h.pullRequestStatus.state = "MERGED";
  await tick(watcher);
  assert.equal(h.saved().outcome, "merged");
  assert.deepEqual(h.jira.moves, ["Done"]);
});

test("commands from anyone else, or edited by anyone else, are ignored", async () => {
  const h = await harness({ jiraKey: "DEMO-1", config, responses: [smallPlan] });
  const watcher = watch(h);
  await tick(watcher);
  h.jira.say("stranger", "/sdlc approve");
  h.jira.say("boss", "/sdlc approve", "stranger");
  h.jira.say("boss", "I would not reply /sdlc approve yet");
  await tick(watcher);
  assert.deepEqual([h.saved().stage, h.saved().status], ["plan", "awaiting_approval"]);
  assert.equal(watcher.lines.filter((line) => /not an approver/.test(line)).length, 2);
});

test("a failure is reported in Jira and can be retried from there", async () => {
  const h = await harness({ jiraKey: "DEMO-1", config, responses: [new Error("overloaded")] });
  const watcher = watch(h);
  await tick(watcher);
  assert.match(h.jira.comments[0]?.text ?? "", /Stopped during plan\noverloaded/);
  h.jira.say("boss", "/sdlc approve");
  await tick(watcher);
  assert.match(h.jira.comments.at(-1)?.text ?? "", /only this is possible: \/sdlc resume/);
  h.respond(plan);
  h.jira.say("boss", "/sdlc resume keep it small");
  await tick(watcher);
  assert.match(h.prompts[1]?.prompt ?? "", /keep it small/);
  assert.equal(h.saved().status, "awaiting_approval");
});

test("labelled issues are taken in once, up to the limit of open runs", async () => {
  const h = await harness({ jiraKey: "DEMO-1", config, responses: [smallPlan] });
  h.jira.labelled = ["DEMO-1", "DEMO-2", "DEMO-3"];
  await tick(watch(h));
  assert.equal(h.store.list().length, 1, "the limit of one open run is already reached");

  h.context.config.jira.maxOpenRuns = 2;
  h.respond(design, plan);
  const wide = { ...watch(h), config: h.context.config };
  h.respond(plan);
  await tick(wide);
  await tick(wide);
  const keys = h.store.list().map((id) => h.store.load(id).jira?.sourceKey);
  assert.deepEqual(keys.sort(), ["DEMO-1", "DEMO-2"]);
});

test("watch refuses unsafe settings", () => {
  const sandbox = { image: "node:24" };
  const jira = { approvers: ["boss"] };
  assert.throws(() => assertWatchable(parseConfig({ testCommand: "x", jira })), /sandbox/);
  assert.throws(() => assertWatchable(parseConfig({ testCommand: "x", sandbox })), /approvers/);
  assert.throws(() => assertWatchable(parseConfig({ jira: { ...jira, intakeLabel: "ai" } })), /projectKey/);
  assertWatchable(parseConfig({ testCommand: "x", sandbox, jira }));
  assert.throws(() => parseConfig({ jira: { intakeLabel: 'a" OR 1=1' } }), /intakeLabel/);
});

async function delivered(options: { config?: unknown } = {}) {
  const h = await harness({ jiraKey: "DEMO-1", config: options.config ?? {}, responses: [smallPlan, write("greet.txt", "hello\n"), approved, delivery] });
  const origin = mkdtempSync(path.join(tmpdir(), "sdlc-origin-"));
  execFileSync("git", ["init", "-q", "--bare", origin]);
  h.git("remote", "add", "origin", origin);
  await advance(h.context);
  await approve(h.context);
  h.git("push", "-q", "origin", "HEAD");
  await approve(h.context);
  return h;
}

test("CI failures and change requests are worked on, and pushed only after approval", async () => {
  const h = await delivered();
  const branch = h.context.state.branch!;
  assert.equal(await followUp(h.context), false);

  // A person adds a commit of their own to the pull request.
  h.git("switch", "-q", branch);
  writeFileSync(path.join(h.root, "theirs.txt"), "x");
  h.git("add", "theirs.txt");
  h.git("commit", "-qm", "Theirs");
  h.git("push", "-q", "origin", branch);
  h.git("reset", "-q", "--hard", "HEAD~1");
  h.git("switch", "-q", "main");

  Object.assign(h.pullRequestStatus, {
    headSha: "bad",
    failedChecks: [{ name: "build", log: "compile error" }],
    requests: [{ id: "c1", author: "ann", text: "Say hi" }],
  });
  h.respond(write("greet.txt", "hi\n"), approved);
  h.context.state.contextFiles.push("greet.txt");
  assert.equal(await followUp(h.context), true);
  const { prompt } = h.prompts.at(-2)!;
  assert.match(prompt, /<human_feedback>\nRequested by ann:\nSay hi\n<\/human_feedback>/);
  assert.match(prompt, /<ci_log>\nCheck "build" failed:\ncompile error/);
  assert.deepEqual([h.context.state.stage, h.context.state.status], ["review", "awaiting_approval"]);
  assert.match(h.git("ls-files"), /theirs.txt/);
  assert.equal(h.pushes.length, 0);

  await approve(h.context);
  assert.deepEqual(h.pushes, [branch]);
  assert.equal(h.pullRequests.length, 1);
  assert.match(h.jira.comments.at(-1)?.text ?? "", /Pull request updated/);
  assert.equal(await followUp(h.context), false, "the same comment and commit are not handled twice");
});

test("follow-ups wait for running checks and respect the limit", async () => {
  const h = await delivered({ config: { maxFollowUps: 0 } });
  Object.assign(h.pullRequestStatus, { checksPending: true, failedChecks: [{ name: "build", log: "" }] });
  assert.equal(await followUp(h.context), false);
  h.pullRequestStatus.checksPending = false;
  assert.equal(await followUp(h.context), false);
  assert.equal(h.context.state.status, "done");
});

test("only one process works in a repository at a time, and a dead one does not block it", async () => {
  const h = await harness({ responses: [] });
  await h.store.exclusively(async () => {
    await assert.rejects(h.store.exclusively(async () => {}), /Another sdlc process/);
  });
  writeFileSync(path.join(h.root, ".sdlc/lock"), "999999999");
  assert.equal(await h.store.exclusively(async () => "ran"), "ran");
});
