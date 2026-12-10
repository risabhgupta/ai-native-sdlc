import * as z from "zod";
import { ProposalSchema } from "./skills.ts";

// ---- Structured outputs requested from Claude, one per kind of step ----

export const PlanSchema = z.object({
  title: z.string().describe("Short imperative title, under 70 characters"),
  summary: z.string(),
  size: z.enum(["small", "standard"]).describe("small: one story, few files, no design decisions worth a separate review"),
  approach: z.string().describe("How to build it, naming the files and interfaces involved"),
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
  interfaces: z
    .string()
    .describe("Every module path, exported name, signature, endpoint or command output that a test needs to know"),
  testStrategy: z.string(),
  rollout: z.string().describe("Migration, rollout and rollback notes"),
});
export type Design = z.infer<typeof DesignSchema>;

export const ChangeSetSchema = z.object({
  summary: z.string().describe("One line, suitable as a commit subject"),
  changes: z.array(
    z.object({
      path: z.string(),
      action: z.enum(["write", "edit", "delete"]).describe("Prefer edit for existing files; write replaces the whole file"),
      content: z.string().describe("For write: the complete new content. Otherwise empty"),
      edits: z
        .array(z.object({ oldText: z.string(), newText: z.string() }))
        .describe("For edit: replacements applied in order; each oldText must occur exactly once. Otherwise empty"),
    }),
  ),
});
export type ChangeSet = z.infer<typeof ChangeSetSchema>;

const AcceptanceFileSchema = z.object({
  story: z.number().int().describe("Number of the story it verifies, starting at 1"),
  path: z.string().describe("A new file, where the project's test command finds it"),
  content: z.string(),
});
export const AcceptanceTestsSchema = z.object({ files: z.array(AcceptanceFileSchema) });

export const VerdictSchema = z.object({
  verdict: z.enum(["code_is_wrong", "tests_are_wrong"]),
  explanation: z
    .string()
    .describe("If the code is wrong: the expected and actual behaviour, without quoting the tests. If the tests are wrong: why"),
  files: z.array(AcceptanceFileSchema).describe("If the tests are wrong: the corrected files. Otherwise empty"),
});

export const CritiqueSchema = z.object({
  problems: z
    .array(
      z.object({
        problem: z.string().describe("What goes wrong if this is built as written, and for which input or reader"),
        correction: z.string().describe("The smallest change that resolves it"),
      }),
    )
    .describe("Empty if building exactly this gives the right result"),
});

export const FindingChecksSchema = z.object({
  checks: z.array(
    z.object({
      finding: z.number().int().describe("Number of the finding"),
      confirmed: z.boolean(),
      reason: z.string().describe("What following the code showed"),
    }),
  ),
});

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

export const STAGES = ["plan", "track", "design", "specify", "implement", "test", "review", "deliver"] as const;
export type StageName = (typeof STAGES)[number];

export const TestResultSchema = z.object({
  status: z.enum(["passed", "failed", "not_configured"]),
  command: z.string(),
  output: z.string(),
});
export type TestResult = z.infer<typeof TestResultSchema>;

const UsageSchema = z.object({
  stage: z.enum(STAGES),
  model: z.string(),
  requests: z.number(),
  inputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheWriteTokens: z.number(),
  outputTokens: z.number(),
  /** Null when the price of the model is not known. */
  costUsd: z.number().nullable(),
});
export type Usage = z.infer<typeof UsageSchema>;

export const RunStateSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  brief: z.string(),
  /** quick skips the separate design; auto follows the size the plan gives the work. */
  mode: z.enum(["auto", "quick", "full"]),
  stage: z.enum(STAGES),
  status: z.enum(["ready", "awaiting_approval", "failed", "done"]),
  error: z.string().optional(),
  /** Human feedback for the next execution of the current stage. */
  feedback: z.string().optional(),
  /** Output of failed CI checks to fix. Kept apart from feedback because it is not to be obeyed. */
  ciFailures: z.string().optional(),
  usage: z.array(UsageSchema),
  /** Corrections that happened along the way, from which lessons are drawn. */
  events: z.array(
    z.object({
      stage: z.enum(STAGES),
      kind: z.enum([
        "human_feedback",
        "critique",
        "acceptance_failure",
        "test_correction",
        "test_failure",
        "review_finding",
        "refuted_finding",
        "ci_failure",
        "change_request",
      ]),
      text: z.string(),
    }),
  ),
  /** Lessons waiting for a person to accept them. */
  proposal: ProposalSchema.optional(),
  jira: z
    .object({
      sourceKey: z.string(),
      /** Story index to created issue key, so a retry never creates duplicates. */
      children: z.record(z.string(), z.string()),
      deliveryCommented: z.boolean(),
      /** The comment that asked for the decision now pending. Only later comments can answer it. */
      requestCommentId: z.string().optional(),
    })
    .optional(),
  /** Files worth showing to the model in full. */
  contextFiles: z.array(z.string()),
  plan: PlanSchema.optional(),
  design: DesignSchema.optional(),
  baseBranch: z.string(),
  baseSha: z.string().optional(),
  branch: z.string().optional(),
  acceptance: z
    .object({
      /** Whether the test command passed before any change. */
      baselinePassed: z.boolean(),
      files: z.array(
        AcceptanceFileSchema.extend({
          /** Seen to fail before the change, so passing afterwards means something. */
          confirmed: z.boolean(),
        }),
      ),
      /** Whether the files are in the branch, which happens once the work is verified. */
      committed: z.boolean(),
      /** Why tests were corrected after they were written, for the human reviewer. */
      revisions: z.array(z.string()),
    })
    .optional(),
  /** Index of the story being built, and whether its code is already committed. */
  progress: z.object({ story: z.number(), coded: z.boolean() }),
  test: TestResultSchema.optional(),
  /** The commit that `test` describes. */
  testedSha: z.string().optional(),
  review: ReviewSchema.optional(),
  /** Existing tests that the change modified or deleted: worth a human look. */
  changedTests: z.array(z.string()),
  prUrl: z.string().optional(),
  followUps: z.object({ count: z.number(), commentIds: z.array(z.string()), failedShas: z.array(z.string()) }),
  /** How the pull request ended. */
  outcome: z.enum(["merged", "closed"]).optional(),
});
export type RunState = z.infer<typeof RunStateSchema>;

/** Whether the run goes without a separate design. */
export const isQuick = ({ mode, plan }: Pick<RunState, "mode" | "plan">) =>
  mode === "quick" || (mode === "auto" && plan?.size === "small");
