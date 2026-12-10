import {
  changeCode,
  checkOutBase,
  checkOutBranch,
  commitAcceptanceTests,
  isVerified,
  makeTestsPass,
  runTests,
  withKey,
  writeAcceptanceTests,
} from "./build.ts";
import { addContextFiles, ask, repositoryContext, required, section, type Context } from "./context.ts";
import { note } from "./learn.ts";
import { adfToText, levelOf, type Jira, type Level } from "./jira.ts";
import { isTestFile } from "./protection.ts";
import { pullRequestBody } from "./render.ts";
import {
  CritiqueSchema,
  DeliverySchema,
  DesignSchema,
  FindingChecksSchema,
  isQuick,
  PlanSchema,
  ReviewSchema,
  type Review,
  type RunState,
  type StageName,
} from "./types.ts";

export interface Stage {
  /** Whether a human must approve the result before the next stage starts. */
  gate: boolean;
  skip?: (state: RunState) => boolean;
  run: (context: Context) => Promise<void>;
}

// ---- Plan ----

async function plan(context: Context): Promise<void> {
  await checkOutBase(context);
  await draftPlan(context);
  await withCritic(context, "plan", (critique) => draftPlan(context, critique));
}

async function draftPlan(context: Context, critique?: Critique): Promise<void> {
  const { state } = context;
  const { files, explorer } = repositoryContext(context);
  state.plan = await ask(context, {
    label: critique ? "Revising the plan" : "Planning",
    skills: ["planning"],
    schema: PlanSchema,
    explorer,
    prompt:
      section("brief", state.brief) +
      files +
      section("previous_plan", state.plan) +
      section("human_feedback", state.feedback) +
      section("critique", critique) +
      "Turn the brief into a delivery plan made of small stories, in the order they should be built, each with testable acceptance criteria. Explore the repository first, so the plan fits what is there. Use as few stories as the work needs: a small fix is one story, with a plan short enough to read in a minute." +
      (state.mode === "quick" ? " Treat this as small work: one story." : "") +
      " If there is human feedback, revise the previous plan accordingly." +
      (critique ? REVISE : ""),
  });
  addContextFiles(state, explorer.seen);
}

/** Has a fresh pair of eyes check a draft, and the draft revised, before a person spends time on it. */
async function withCritic(context: Context, subject: "plan" | "design", revise: (critique: Critique) => Promise<void>): Promise<void> {
  const { state, config, log } = context;
  if (isQuick(state)) return;
  for (let round = 1; round <= config.maxCritiqueRounds; round++) {
    const { files, explorer } = repositoryContext(context);
    const { problems } = await ask(context, {
      label: `Checking the ${subject}`,
      skills: ["critiquing"],
      schema: CritiqueSchema,
      explorer,
      prompt:
        section("brief", state.brief) +
        section("plan", state.plan) +
        (subject === "design" ? section("design", state.design) : "") +
        files +
        section("human_feedback", state.feedback) +
        `Check the ${subject} against the brief and the code. ${subject === "design" ? "The plan is already approved, so report problems of the design only." : ""} Report only problems that would lead to the wrong result or force someone to guess.`,
    });
    log(`  ${problems.length === 0 ? "No problems" : `${problems.length} problems`} found in the ${subject}`);
    if (problems.length === 0) return;
    for (const { problem } of problems) note(state, "critique", problem);
    await revise(problems);
  }
}

type Critique = { problem: string; correction: string }[];
const REVISE = " An independent reader checked the previous version and reported the problems in the critique. Resolve each one that holds, keep everything else as it is, and leave a point alone if it is mistaken.";

// ---- Track: runs once the plan is approved, so nothing unapproved ever reaches the Jira board ----

const CHILD_LEVEL: Record<Level, Level | undefined> = { epic: "standard", standard: "subtask", subtask: undefined };

async function track(context: Context): Promise<void> {
  const { state, config, save, log } = context;
  const plan = required(state, "plan");
  if (!state.jira) {
    if (!config.jira.projectKey || !config.jira.createIssues) return;
    const sourceKey = await context.jira().createIssue({
      projectKey: config.jira.projectKey,
      level: isQuick(state) ? "standard" : "epic",
      summary: plan.title,
      description: plan.summary,
    });
    state.jira = { sourceKey, children: {}, deliveryCommented: false };
    save();
    log(`  Created Jira issue ${sourceKey}`);
  }
  const { sourceKey, children } = state.jira;
  // Quick work is a single story, which the source issue already stands for.
  if (config.jira.createIssues && !isQuick(state)) {
    const source = await context.jira().getIssue(sourceKey);
    const level = CHILD_LEVEL[levelOf(source.fields.issuetype)];
    if (!level) log(`  ${sourceKey} is a sub-task, so its stories are not created in Jira`);
    for (const [index, story] of plan.stories.entries()) {
      if (!level || children[index]) continue;
      const key = await context.jira().createIssue({
        projectKey: source.fields.project.key,
        level,
        summary: story.title,
        description: `${story.description}\nAcceptance criteria:\n${story.acceptanceCriteria.map((c) => `- ${c}`).join("\n")}`,
        parentKey: sourceKey,
      });
      children[index] = key;
      save();
      log(`  Created Jira issue ${key}: ${story.title}`);
    }
  }
  await moveIssue(context, config.jira.transitions.start);
}

export async function moveIssue({ state, jira, log }: Context, transition: string | undefined): Promise<void> {
  if (!state.jira || !transition) return;
  const { sourceKey } = state.jira;
  const moved = await jira().transition(sourceKey, transition);
  log(moved ? `  Moved ${sourceKey} to "${transition}"` : `  Warning: ${sourceKey} has no "${transition}" transition available now`);
}

// ---- Design ----

async function design(context: Context): Promise<void> {
  await checkOutBase(context);
  await draftDesign(context);
  await withCritic(context, "design", (critique) => draftDesign(context, critique));
}

async function draftDesign(context: Context, critique?: Critique): Promise<void> {
  const { state } = context;
  const { files, explorer } = repositoryContext(context);
  state.design = await ask(context, {
    label: critique ? "Revising the design" : "Designing",
    skills: ["designing"],
    schema: DesignSchema,
    explorer,
    prompt:
      section("plan", state.plan) +
      files +
      section("previous_design", state.design) +
      section("human_feedback", state.feedback) +
      section("critique", critique) +
      "Write the technical design for this plan, listing every file to create, modify or delete, tests included. Explore the code to change, its callers, its tests and the conventions to follow. Acceptance tests will be written from your interfaces section alone by someone who does not see the implementation, so make it exact. Git, CI, editor and AI agent configuration can only be changed by a person, so leave those files out and mention them under rollout if they need to change. If there is human feedback, revise the previous design accordingly." +
      (critique ? REVISE : ""),
  });
  addContextFiles(state, [...explorer.seen, ...state.design.files.map(({ path }) => path)]);
}

// ---- Implement: one verified story at a time ----

async function implement(context: Context): Promise<void> {
  const { state, save, log } = context;
  await checkOutBranch(context);
  const { stories } = required(state, "plan");
  while (state.progress.story < stories.length) {
    const index = state.progress.story;
    const story = stories[index];
    log(`  Story ${index + 1}/${stories.length}: ${story?.title}`);
    if (!state.progress.coded) {
      await changeCode(context, {
        label: "Implementing",
        skills: ["implementing"],
        optional: index > 0,
        task:
          section("story", story) +
          section("human_feedback", state.feedback) +
          `Implement story ${index + 1} completely, including its own unit tests. Earlier stories are already done; leave later ones for later.`,
      });
      state.progress.coded = true;
      save();
    }
    await makeTestsPass(context, index + 1);
    state.progress = { story: index + 1, coded: false };
    save();
  }
}

async function test(context: Context): Promise<void> {
  await checkOutBranch(context);
  if (!(await isVerified(context))) await makeTestsPass(context);
}

// ---- Review ----

const isBlocked = (review: Review) =>
  review.findings.some(({ severity }) => severity === "blocking") || review.acceptanceCriteria.some(({ met }) => !met);

async function review(context: Context): Promise<void> {
  const { state, config, workspace } = context;
  await checkOutBranch(context);
  if (state.feedback || state.ciFailures) {
    await changeCode(context, {
      label: "Addressing feedback",
      skills: state.ciFailures ? ["debugging", "implementing"] : ["implementing"],
      task:
        section("review", state.review) +
        section("human_feedback", state.feedback) +
        section("ci_log", state.ciFailures) +
        "Make the changes the human feedback asks for, if there is any, and fix the cause of any CI failures shown.",
    });
    // Applied and committed, so a retry must not apply it a second time.
    delete state.feedback;
    delete state.ciFailures;
    context.save();
  }
  await test(context);
  for (let round = 1; ; round++) {
    const diff = await workspace.git("diff", `${required(state, "baseSha")}...HEAD`);
    const { files, explorer } = repositoryContext(context);
    state.review = await ask(context, {
      label: `Reviewing (round ${round}/${config.maxReviewRounds})`,
      skills: ["reviewing-code"],
      schema: ReviewSchema,
      explorer,
      prompt:
        section("plan", state.plan) +
        section("design", state.design) +
        files +
        section("diff", diff) +
        section("acceptance_tests", state.acceptance?.files) +
        section("test_result", state.test) +
        "Review this diff as a sceptical engineer who did not write it. Use the tools to check callers and surrounding code. Look for correctness, security, data loss, missing error handling, missing tests, and tests that were weakened or code that special-cases them. Mark a finding blocking only if it must be fixed before merging, and back it with a concrete failure. Assess every acceptance criterion in the plan against evidence in the diff; if the tests were not run, do not claim that they pass. Whoever fixes your findings must not learn what the acceptance tests contain, so describe behaviour and never quote those tests.",
    });
    await checkFindings(context, diff);
    context.save();
    if (!isBlocked(state.review) || round >= config.maxReviewRounds) break;
    await changeCode(context, {
      label: "Addressing review",
      skills: ["debugging", "implementing"],
      task: section("review", state.review) + "Fix every blocking finding and every acceptance criterion that is not met.",
    });
    await test(context);
  }
  const changes = await workspace.git("diff", "--numstat", "--no-renames", "--diff-filter=MD", "-z", `${required(state, "baseSha")}...HEAD`);
  // Adding tests to a file is harmless. Only lines taken away can hide a problem.
  state.changedTests = changes
    .split("\0")
    .map((line) => line.split("\t"))
    .filter(([, removed, file]) => removed !== "0" && file && isTestFile(file))
    .map(([, , file = ""]) => file);
  await commitAcceptanceTests(context);
}

/** Has blocking findings tried to be proven wrong, because acting on a mistaken one damages correct code. */
async function checkFindings(context: Context, diff: string): Promise<void> {
  const { state, log } = context;
  const blocking = required(state, "review").findings.filter(({ severity }) => severity === "blocking");
  if (blocking.length === 0) return;
  const { files, explorer } = repositoryContext(context);
  const { checks } = await ask(context, {
    label: "Checking the findings",
    skills: ["reviewing-code"],
    schema: FindingChecksSchema,
    explorer,
    prompt:
      section("plan", state.plan) +
      section("design", state.design) +
      files +
      section("diff", diff) +
      section("findings", blocking.map((finding, index) => ({ finding: index + 1, ...finding }))) +
      "Someone else reported these findings. Check each one by following the code, and say whether it is confirmed.",
  });
  for (const [index, finding] of blocking.entries()) {
    const refutation = checks.find((check) => check.finding === index + 1 && !check.confirmed);
    if (refutation) {
      // Still shown to the human, who may see it differently.
      finding.severity = "minor";
      finding.issue += ` (Checked and not confirmed: ${refutation.reason})`;
    }
    note(state, refutation ? "refuted_finding" : "review_finding", finding.issue);
  }
  log(`  ${blocking.filter(({ severity }) => severity === "blocking").length} of ${blocking.length} blocking findings confirmed`);
}

// ---- Deliver ----

async function deliver(context: Context): Promise<void> {
  const { state, config, workspace, codeHost, save, log } = context;
  await checkOutBranch(context);
  if (await workspace.git("status", "--porcelain", "--untracked-files=no")) {
    throw new Error("The branch has uncommitted changes that would not be delivered; commit or discard them, then run `sdlc resume`");
  }
  // Covers commits a human added to the branch while the review was waiting.
  if (!(await isVerified(context)) && !(await runTests(context)).passed) {
    throw new Error("Tests fail on the latest commit of the branch; fix them, then run `sdlc resume`");
  }
  const branch = required(state, "branch");
  const isUpdate = state.prUrl !== undefined;
  if (isUpdate) {
    await codeHost.push(workspace, branch);
  } else {
    const delivery = await ask(context, {
      label: "Writing the pull request",
      skills: ["writing-pull-requests"],
      schema: DeliverySchema,
      prompt:
        section("plan", state.plan) +
        section("review", state.review) +
        section("diff", await workspace.git("diff", `${required(state, "baseSha")}...HEAD`)) +
        "Write the pull request title, summary and release notes for this diff.",
    });
    state.prUrl = await codeHost.publish(workspace, {
      base: state.baseBranch,
      branch,
      title: withKey(state, delivery.title),
      body: pullRequestBody(state, delivery),
    });
    save();
  }
  log(`  Pull request: ${state.prUrl}`);
  if (state.jira && !state.jira.deliveryCommented) {
    const news = state.followUps.count > 0 ? "Pull request updated" : "Pull request ready for review";
    await context.jira().comment(state.jira.sourceKey, `${news}: ${state.prUrl}`);
    state.jira.deliveryCommented = true;
    save();
  }
  if (state.followUps.count === 0) await moveIssue(context, config.jira.transitions.review);
  await checkOutBase(context);
}

export const stages: Record<StageName, Stage> = {
  plan: { gate: true, run: plan },
  track: { gate: false, run: track },
  design: { gate: true, skip: isQuick, run: design },
  specify: { gate: false, run: writeAcceptanceTests },
  implement: { gate: false, run: implement },
  test: { gate: false, run: test },
  review: { gate: true, run: review },
  deliver: { gate: false, run: deliver },
};

/** The text of a Jira issue, as the brief for a run. */
export async function briefFromIssue(jira: Jira, key: string): Promise<string> {
  const { fields } = await jira.getIssue(key);
  return `${fields.summary}\n\n${adfToText(fields.description)}`.trim();
}
