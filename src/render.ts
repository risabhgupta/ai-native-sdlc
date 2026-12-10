import { isQuick, type Design, type Plan, type Review, type RunState } from "./types.ts";
import { totalCost } from "./usage.ts";

const bullets = (items: string[]) => items.map((item) => `- ${item}`).join("\n") || "- None";

function planMarkdown(plan: Plan, mode: RunState["mode"]): string {
  const stories = plan.stories
    .map(
      (story, i) =>
        `### ${i + 1}. ${story.title}\n\n${story.description}\n\nAcceptance criteria:\n\n${bullets(story.acceptanceCriteria)}`,
    )
    .join("\n\n");
  return `# Plan: ${plan.title}

${plan.summary}

Next: ${isQuick({ mode, plan }) ? "build it directly, without a separate design (quick mode)" : "a technical design for approval (full mode)"}

## Approach

${plan.approach}

## Goals

${bullets(plan.goals)}

## Non-goals

${bullets(plan.nonGoals)}

## Stories

${stories}

## Risks

${bullets(plan.risks)}

## Open questions

${bullets(plan.openQuestions)}
`;
}

function designMarkdown(design: Design): string {
  return `# Design

${design.overview}

## Decisions

${bullets(design.decisions.map(({ decision, rationale }) => `**${decision}** ${rationale}`))}

## Interfaces

${design.interfaces}

## Files

${bullets(design.files.map(({ path, action, purpose }) => `\`${path}\` (${action}): ${purpose}`))}

## Test strategy

${design.testStrategy}

## Rollout

${design.rollout}
`;
}

/** What was verified and how far it can be trusted. */
function verification({ test, acceptance, changedTests }: RunState): string {
  const facts = [
    !test || test.status === "not_configured"
      ? "Tests were not run: no `testCommand` is configured"
      : `\`${test.command}\` ${test.status}`,
  ];
  if (acceptance) {
    const confirmed = acceptance.files.filter((file) => file.confirmed).length;
    facts.push(
      `${acceptance.files.length} acceptance test files were written independently of the code; ${confirmed} of them were seen to fail before the change`,
    );
    if (!acceptance.baselinePassed) facts.push("The test command already failed before the change");
    facts.push(...acceptance.revisions.map((reason) => `**Check this:** the acceptance tests were corrected afterwards. ${reason}`));
  }
  facts.push(...changedTests.map((file) => `**Check this:** the existing test \`${file}\` had lines changed or removed`));
  return bullets(facts);
}

function reviewMarkdown(state: RunState, review: Review): string {
  const findings = review.findings.map(
    ({ severity, path, issue, suggestion }) => `**${severity}** \`${path}\`: ${issue} Suggestion: ${suggestion}`,
  );
  const criteria = review.acceptanceCriteria.map(
    ({ criterion, met, evidence }) => `${met ? "Met" : "**Not met**"}: ${criterion} (${evidence})`,
  );
  return `# Review

${review.summary}

Branch: \`${state.branch}\`

## Verification

${verification(state)}

## Findings

${bullets(findings)}

## Acceptance criteria

${bullets(criteria)}
`;
}

/** The readable documents of a run. */
export function artifacts(state: RunState): { name: string; content: string }[] {
  return [
    ...(state.plan ? [{ name: "plan.md", content: planMarkdown(state.plan, state.mode) }] : []),
    ...(state.design ? [{ name: "design.md", content: designMarkdown(state.design) }] : []),
    ...(state.review ? [{ name: "review.md", content: reviewMarkdown(state, state.review) }] : []),
  ];
}

/** The document to read before deciding on the current stage. */
export const artifactOf = (state: RunState) => artifacts(state).find(({ name }) => name === `${state.stage}.md`);

export function costLine(state: RunState): string {
  const { usd, complete } = totalCost(state);
  const requests = state.usage.reduce((sum, usage) => sum + usage.requests, 0);
  return `about $${usd.toFixed(2)}${complete ? "" : " plus models of unknown price"} at API prices, ${requests} requests`;
}

export function costTable(state: RunState): string {
  return state.usage
    .map(
      ({ stage, model, requests, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, costUsd }) =>
        `  ${stage.padEnd(10)} ${model}: ${requests} requests, ${inputTokens + cacheWriteTokens + cacheReadTokens} in (${cacheReadTokens} cached), ${outputTokens} out, ${costUsd === null ? "price unknown" : `$${costUsd.toFixed(2)}`}`,
    )
    .join("\n");
}

export function pullRequestBody(state: RunState, delivery: { summary: string; releaseNotes: string[] }): string {
  const criteria = state.review?.acceptanceCriteria.map(({ criterion, met }) => `- [${met ? "x" : " "}] ${criterion}`);
  const findings = state.review?.findings.map(({ severity, path, issue }) => `**${severity}** \`${path}\`: ${issue}`);
  return `${state.jira ? `Jira: ${state.jira.sourceKey}\n\n` : ""}${delivery.summary}

## Acceptance criteria

As assessed by the AI review:

${criteria?.join("\n") || "- None recorded"}

## Verification

${verification(state)}

## Open review findings

${bullets(findings ?? [])}

## Release notes

${bullets(delivery.releaseNotes)}
`;
}
