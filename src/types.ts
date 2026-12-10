import * as z from "zod";

// ---- Structured outputs requested from Claude, one per kind of step ----

export const PlanSchema = z.object({
  title: z.string().describe("Short imperative title, under 70 characters"),
  summary: z.string(),
  goals: z.array(z.string()),
  nonGoals: z.array(z.string()),
  stories: z.array(
    z.object({
      title: z.string(),
      description: z.string(),
      acceptanceCriteria: z.array(z.string()).describe("Each one independently testable"),
    }),
  ),
  risks: z.array(z.string()),
  openQuestions: z.array(z.string()).describe("Questions only a human can answer"),
});
export type Plan = z.infer<typeof PlanSchema>;

export const FileSelectionSchema = z.object({
  paths: z.array(z.string()).describe("Repository paths, copied exactly from the listing"),
});

export const DesignSchema = z.object({
  overview: z.string(),
  decisions: z.array(z.object({ decision: z.string(), rationale: z.string() })),
  files: z.array(
    z.object({
      path: z.string(),
      action: z.enum(["create", "modify", "delete"]),
      purpose: z.string(),
    }),
  ),
  testStrategy: z.string(),
  rollout: z.string().describe("Migration, rollout and rollback notes"),
});
export type Design = z.infer<typeof DesignSchema>;

export const ChangeSetSchema = z.object({
  summary: z.string().describe("One line, suitable as a commit subject"),
  changes: z.array(
    z.object({
      path: z.string(),
      action: z.enum(["write", "delete"]),
      content: z.string().describe("Complete new file content; empty for delete"),
    }),
  ),
});
export type ChangeSet = z.infer<typeof ChangeSetSchema>;

export const ReviewSchema = z.object({
  summary: z.string(),
  findings: z.array(
    z.object({
      severity: z.enum(["blocking", "minor"]),
      path: z.string(),
      issue: z.string(),
      suggestion: z.string(),
    }),
  ),
  acceptanceCriteria: z.array(
    z.object({ criterion: z.string(), met: z.boolean(), evidence: z.string() }),
  ),
});
export type Review = z.infer<typeof ReviewSchema>;

export const DeliverySchema = z.object({
  title: z.string().describe("Pull request title, under 70 characters, without an issue key"),
  summary: z.string().describe("Markdown: what changed and why"),
  releaseNotes: z.array(z.string()).describe("User-facing release notes"),
});

// ---- Persisted run state ----

export const STAGES = ["plan", "design", "implement", "test", "review", "deliver"] as const;
export type StageName = (typeof STAGES)[number];

export const TestResultSchema = z.object({
  status: z.enum(["passed", "failed", "not_configured"]),
  command: z.string(),
  output: z.string(),
});
export type TestResult = z.infer<typeof TestResultSchema>;

export const RunStateSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  brief: z.string(),
  stage: z.enum(STAGES),
  status: z.enum(["ready", "awaiting_approval", "failed", "done"]),
  error: z.string().optional(),
  /** Human feedback for the next execution of the current stage. */
  feedback: z.string().optional(),
  jira: z
    .object({
      sourceKey: z.string(),
      /** Story index to created issue key, so a retry never creates duplicates. */
      children: z.record(z.string(), z.string()),
      deliveryCommented: z.boolean(),
    })
    .optional(),
  contextFiles: z.array(z.string()),
  plan: PlanSchema.optional(),
  design: DesignSchema.optional(),
  baseBranch: z.string().optional(),
  baseSha: z.string().optional(),
  branch: z.string().optional(),
  test: TestResultSchema.optional(),
  /** The commit that `test` describes. */
  testedSha: z.string().optional(),
  review: ReviewSchema.optional(),
  prUrl: z.string().optional(),
});
export type RunState = z.infer<typeof RunStateSchema>;
