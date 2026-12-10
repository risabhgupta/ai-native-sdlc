import type { Design, Plan, Review, RunState, TestResult } from "./types.ts";

const bullets = (items: string[]) => items.map((item) => `- ${item}`).join("\n") || "- None";

export function planMarkdown(plan: Plan): string {
  const stories = plan.stories
    .map(
      (story, i) =>
        `### ${i + 1}. ${story.title}\n\n${story.description}\n\nAcceptance criteria:\n\n${bullets(story.acceptanceCriteria)}`,
    )
    .join("\n\n");
  return `# Plan: ${plan.title}

${plan.summary}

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

export function designMarkdown(design: Design): string {
  return `# Design

${design.overview}

## Decisions

${bullets(design.decisions.map(({ decision, rationale }) => `**${decision}** ${rationale}`))}

## Files

${bullets(design.files.map(({ path, action, purpose }) => `\`${path}\` (${action}): ${purpose}`))}

## Test strategy

${design.testStrategy}

## Rollout

${design.rollout}
`;
}

export function testLine(test: TestResult | undefined): string {
  if (!test || test.status === "not_configured") return "Not run: no `testCommand` is configured";
  return `\`${test.command}\` ${test.status}`;
}

export function reviewMarkdown(review: Review, test: TestResult | undefined): string {
  const findings = review.findings.map(
    ({ severity, path, issue, suggestion }) => `**${severity}** \`${path}\`: ${issue} Suggestion: ${suggestion}`,
  );
  const criteria = review.acceptanceCriteria.map(
    ({ criterion, met, evidence }) => `${met ? "Met" : "**Not met**"}: ${criterion} (${evidence})`,
  );
  return `# Review

${review.summary}

Tests: ${testLine(test)}

## Findings

${bullets(findings)}

## Acceptance criteria

${bullets(criteria)}
`;
}

export function pullRequestBody(
  state: RunState,
  delivery: { summary: string; releaseNotes: string[] },
): string {
  const criteria = state.review?.acceptanceCriteria.map(({ criterion, met }) => `- [${met ? "x" : " "}] ${criterion}`);
  const findings = state.review?.findings.map(({ severity, path, issue }) => `**${severity}** \`${path}\`: ${issue}`);
  return `${state.jira ? `Jira: ${state.jira.sourceKey}\n\n` : ""}${delivery.summary}

## Acceptance criteria

As assessed by the AI review:

${criteria?.join("\n") || "- None recorded"}

## Tests

${testLine(state.test)}

## Open review findings

${bullets(findings ?? [])}

## Release notes

${bullets(delivery.releaseNotes)}
`;
}
