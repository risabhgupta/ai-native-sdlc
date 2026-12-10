import { acceptancePaths, addContextFiles, ask, repositoryContext, required, section, type Context } from "./context.ts";
import { note } from "./learn.ts";
import { runCommand } from "./sandbox.ts";
import type { SkillName } from "./skills.ts";
import { AcceptanceTestsSchema, ChangeSetSchema, VerdictSchema, type RunState } from "./types.ts";
import { ChangeRejected } from "./workspace.ts";

const MAX_CHANGE_ATTEMPTS = 3;
const MAX_TEST_REVISIONS = 2;

export const withKey = (state: RunState, text: string) => (state.jira ? `${state.jira.sourceKey}: ${text}` : text);

/** Puts the run's own branch in the working tree, creating it from the base branch the first time. */
export async function checkOutBranch({ state, workspace, save }: Context): Promise<void> {
  if (state.branch) {
    if ((await workspace.currentBranch()) === state.branch) return;
    await workspace.assertClean();
    await workspace.git("switch", state.branch);
    return;
  }
  await checkOutBase({ state, workspace });
  await workspace.assertClean();
  const slug = required(state, "plan").title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-|-$/g, "");
  // The Jira key in the branch name is what Jira's GitHub integration links on.
  const branch = [state.jira?.sourceKey, slug, state.id.split("-").at(-1)].filter(Boolean).join("-");
  const baseSha = await workspace.head();
  await workspace.git("switch", "-c", branch);
  Object.assign(state, { baseSha, branch });
  save();
}

/** Planning must look at the base branch, not at another run's unfinished work. */
export async function checkOutBase({ state, workspace }: Pick<Context, "state" | "workspace">): Promise<void> {
  if ((await workspace.currentBranch()) === state.baseBranch) return;
  await workspace.assertClean();
  await workspace.git("switch", state.baseBranch);
}

/** Has the model change code and commits the result. Returns its summary, or undefined if it saw nothing to change. */
export async function changeCode(
  context: Context,
  { label, task, skills, optional = false }: { label: string; task: string; skills: readonly SkillName[]; optional?: boolean },
): Promise<string | undefined> {
  const { state, workspace, log } = context;
  const reserved = acceptancePaths(state);
  let rejection = "";
  for (let attempt = 1; ; attempt++) {
    const { files, explorer } = repositoryContext(context);
    const changeSet = await ask(context, {
      label,
      skills,
      schema: ChangeSetSchema,
      explorer,
      prompt:
        section("plan", state.plan) +
        section("design", state.design) +
        files +
        section("reserved_paths", reserved.join("\n")) +
        `${task}\n\nUse the tools to read whatever else you need before changing it. Independent acceptance tests that you cannot see live at the reserved paths, if there are any; do not create or look for those files. Git, CI, editor and AI agent configuration can only be changed by a person. Write invisible and combining characters in code as escape sequences, never as the characters themselves; in your JSON answer that takes a doubled backslash.` +
        (optional ? " If nothing needs to change, return no changes." : "") +
        (rejection && `\n\nYour previous answer was not applied:\n${rejection}`),
    });
    addContextFiles(state, explorer.seen);
    if (changeSet.changes.length === 0) {
      if (optional) return undefined;
      rejection = "It contained no changes.";
    } else {
      try {
        await workspace.applyAndCommit({ ...changeSet, summary: withKey(state, changeSet.summary) }, { seen: explorer.seen, reserved });
        addContextFiles(state, changeSet.changes.map(({ path }) => path));
        log(`  Committed: ${changeSet.summary}`);
        return changeSet.summary;
      } catch (error) {
        if (!(error instanceof ChangeRejected)) throw error;
        rejection = error.message;
      }
    }
    if (attempt === MAX_CHANGE_ATTEMPTS) throw new Error(`${label}: no usable change after ${attempt} attempts. ${rejection}`);
    log(`  Not applied: ${rejection.split("\n")[0]}`);
  }
}

// ---- Acceptance tests, written by a step that never sees the implementation ----

const TEST_AUTHOR = `Each test must check observable behaviour through the interfaces given, not implementation details. Do not test behaviour that the plan and design leave open.`;

export async function writeAcceptanceTests(context: Context): Promise<void> {
  const { state, config, workspace, save, log } = context;
  await checkOutBranch(context);
  if (!config.testCommand) {
    log("  Warning: no testCommand is configured, so there are no acceptance tests");
    return;
  }
  const baseline = await execute(context, new Map());
  const baselinePassed = baseline.status === "passed";
  if (!baselinePassed) log("  Warning: the test command already fails before any change");

  let problem = "";
  for (let attempt = 1; ; attempt++) {
    const { files, explorer } = repositoryContext(context);
    const { files: written } = await ask(context, {
      label: "Writing acceptance tests",
      skills: ["writing-acceptance-tests"],
      schema: AcceptanceTestsSchema,
      explorer,
      prompt:
        section("plan", state.plan) +
        section("design", state.design) +
        files +
        section("test_command", config.testCommand) +
        section("human_feedback", state.feedback) +
        `Write acceptance tests for every story, before it is implemented by someone who will not see them. Cover each acceptance criterion, with edge cases. ${TEST_AUTHOR} The tests for a story may rely on earlier stories but not later ones. Use new files that the test command picks up without changing any configuration; look at how existing tests are named and run.` +
        (problem && `\n\nYour previous answer had this problem:\n${problem}`),
    });
    problem = await problemWith(written);
    if (!problem) {
      const failing = new Set<number>();
      for (const story of new Set(written.map((file) => file.story))) {
        if (!baselinePassed) break;
        const result = await execute(context, overlay(written.filter((file) => file.story === story)));
        if (result.status === "failed") failing.add(story);
      }
      const checked = written.map((file) => ({ ...file, confirmed: failing.has(file.story) }));
      const unconfirmed = checked.filter(({ confirmed }) => !confirmed).map(({ path }) => path);
      if (unconfirmed.length === 0 || !baselinePassed || attempt === 2) {
        if (unconfirmed.length > 0) log(`  Warning: not seen to fail before the change: ${unconfirmed.join(", ")}`);
        state.acceptance = { baselinePassed, files: checked, committed: false, revisions: [] };
        save();
        return;
      }
      problem = `The test command passes with these files even though nothing is implemented yet, so it either does not run them or they check nothing new: ${unconfirmed.join(", ")}`;
    } else if (attempt === MAX_CHANGE_ATTEMPTS) {
      throw new Error(`No usable acceptance tests after ${attempt} attempts. ${problem}`);
    }
    log(`  Asking again: ${problem.split("\n")[0]}`);
  }

  async function problemWith(written: { story: number; path: string }[]): Promise<string> {
    const stories = required(state, "plan").stories.length;
    if (new Set(written.map(({ path }) => path)).size !== written.length) return "Two files have the same path.";
    for (let story = 1; story <= stories; story++) {
      if (!written.some((file) => file.story === story)) return `Story ${story} has no tests.`;
    }
    for (const { path, story } of written) {
      if (story < 1 || story > stories) return `${path} names story ${story}, which does not exist.`;
      try {
        await workspace.assertWritable(path);
      } catch (error) {
        if (error instanceof ChangeRejected) return error.message;
        throw error;
      }
      if (workspace.exists(path)) return `${path} already exists; use a new file.`;
    }
    return "";
  }
}

const overlay = (files: { path: string; content: string }[]) => new Map(files.map(({ path, content }) => [path, content]));

async function execute({ config, workspace, log }: Context, files: Map<string, string | null>) {
  const command = config.testCommand;
  if (!command) throw new Error("No testCommand is configured");
  log(`  Running ${command}`);
  return workspace.withFiles(files, () => runCommand(workspace.root, command, config.testTimeoutSeconds, config.sandbox));
}

// ---- Verification ----

/** Whether the last test run covers the current commit and did not fail. */
export async function isVerified({ state, workspace }: Context): Promise<boolean> {
  return state.test !== undefined && state.test.status !== "failed" && state.testedSha === (await workspace.head());
}

/** Runs the tests, with the acceptance tests of the first `stories` stories. */
export async function runTests(context: Context, stories = Infinity): Promise<{ passed: boolean; acceptance: boolean }> {
  const { state, config, workspace, log, save } = context;
  const testedSha = await workspace.head();
  if (!config.testCommand) {
    Object.assign(state, { testedSha, test: { status: "not_configured", command: "", output: "" } });
    log("  Warning: no testCommand is configured, so nothing was verified by running it");
    save();
    return { passed: true, acceptance: false };
  }
  adoptHumanEdits(context);
  const files = state.acceptance?.files.filter(({ story }) => story <= stories) ?? [];
  let result = await execute(context, overlay(files));
  let acceptance = false;
  if (result.status === "failed" && files.length > 0) {
    // Find out whose failure it is. The acceptance tests' own output must not reach the step that writes the code.
    const without = await execute(context, new Map(files.map(({ path }) => [path, null])));
    if (without.status === "passed") acceptance = true;
    else result = without;
  }
  Object.assign(state, { testedSha, test: result });
  log(`  ${acceptance ? "Acceptance tests" : "Tests"} ${result.status}`);
  save();
  return { passed: result.status === "passed", acceptance };
}

/** Once the acceptance tests are in the branch, a person may have corrected or removed them there. */
function adoptHumanEdits({ state: { acceptance }, workspace }: Context): void {
  if (!acceptance?.committed) return;
  acceptance.files = acceptance.files.flatMap((file) => {
    const content = workspace.read(file.path);
    return content === undefined ? [] : [{ ...file, content }];
  });
}

/** Runs the tests and has failures fixed until they pass or the attempts run out. */
export async function makeTestsPass(context: Context, stories = Infinity): Promise<void> {
  const { state, config } = context;
  const earlier: { failure: string; change: string }[] = [];
  for (let fixes = 0; ; fixes++) {
    const { passed, acceptance } = await runTests(context, stories);
    if (passed) return;
    const output = required(state, "test").output;
    if (fixes >= config.maxFixAttempts) {
      throw new Error(
        `${acceptance ? "Acceptance tests" : "Tests"} still fail after ${fixes} fix attempts. To give guidance: sdlc resume --feedback "..."\n${output.slice(-3_000)}`,
      );
    }
    let failure = output;
    if (acceptance) {
      const explanation = await judgeFailure(context, output, stories);
      if (explanation === undefined) continue;
      failure = explanation;
    }
    note(state, acceptance ? "acceptance_failure" : "test_failure", failure.slice(-1_000));
    const change = await changeCode(context, {
      label: `Fixing tests (${fixes + 1}/${config.maxFixAttempts})`,
      skills: ["debugging", "implementing"],
      task:
        section("earlier_attempts", earlier.length > 0 ? earlier : undefined) +
        section(acceptance ? "acceptance_failure" : "test_output", failure) +
        section("human_feedback", state.feedback) +
        "Verification failed as described. Fix the underlying cause. Do not delete, skip or weaken tests, and do not special-case them.",
    });
    earlier.push({ failure: failure.slice(-1_000), change: change ?? "" });
  }
}

/** The test author decides who is wrong. Returns what the code gets wrong, or undefined after correcting the tests. */
async function judgeFailure(context: Context, output: string, stories: number): Promise<string | undefined> {
  const { state, workspace, save, log } = context;
  const acceptance = required(state, "acceptance");
  const tests = acceptance.files.filter(({ story }) => story <= stories);
  const verdict = await ask(context, {
    label: "Judging the acceptance failure",
    skills: ["writing-acceptance-tests"],
    schema: VerdictSchema,
    prompt:
      section("plan", state.plan) +
      section("design", state.design) +
      section("acceptance_tests", tests.map(({ story, path, content }) => ({ story, path, content }))) +
      section("test_output", output) +
      section("human_feedback", state.feedback) +
      `You wrote these acceptance tests, and they fail against the implementation. Decide which is wrong by comparing the tests with the plan and design. The tests are wrong only if they are broken or demand something the plan and design do not. Never relax a test because the implementation behaves differently. ${TEST_AUTHOR}`,
  });
  if (verdict.verdict === "code_is_wrong") return verdict.explanation;
  if (acceptance.revisions.length >= MAX_TEST_REVISIONS) {
    throw new Error(`The acceptance tests were already corrected ${MAX_TEST_REVISIONS} times and still seem wrong: ${verdict.explanation}`);
  }
  for (const { path, content } of verdict.files) {
    const file = acceptance.files.find((candidate) => candidate.path === path);
    if (file && file.content !== content) Object.assign(file, { content, confirmed: false });
  }
  acceptance.revisions.push(verdict.explanation);
  note(state, "test_correction", verdict.explanation);
  if (acceptance.committed) await workspace.commitFiles(acceptance.files, withKey(state, "Correct acceptance tests"));
  save();
  log(`  Corrected the acceptance tests: ${verdict.explanation}`);
  return undefined;
}

/** Adds the acceptance tests to the branch, once the work they judged is finished. */
export async function commitAcceptanceTests(context: Context): Promise<void> {
  const { state, workspace, save } = context;
  if (!state.acceptance || state.acceptance.committed) return;
  const verified = await isVerified(context);
  await workspace.commitFiles(state.acceptance.files, withKey(state, "Add acceptance tests"));
  // The tests ran with exactly these files in place, so the result still describes the new commit.
  if (verified) state.testedSha = await workspace.head();
  state.acceptance.committed = true;
  save();
}
