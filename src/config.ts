import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import * as z from "zod";
import { SKILLS } from "./skills.ts";

export const CONFIG_FILE = "sdlc.config.json";

const SandboxSchema = z.strictObject({
  /** Image with the project's toolchain, plus `sh` and `tar`. */
  image: z.string().min(1),
  network: z.enum(["none", "bridge"]).default("none"),
  memory: z.string().default("4g"),
  cpus: z.number().positive().default(2),
  /** Directory names not copied in, such as node_modules built for another platform. */
  exclude: z.array(z.string()).default([]),
});
export type SandboxConfig = z.infer<typeof SandboxSchema>;

const ConfigSchema = z.strictObject({
  /** claude-code launches a Claude Code session for each step, with your login. api calls the Claude API with a key. */
  backend: z.enum(["claude-code", "api"]).default("claude-code"),
  model: z.string().default("claude-opus-5-5"),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).default("high"),
  /** A run stops before its next step once it has used this much, at the list prices of the API. */
  maxCostUsd: z.number().positive().default(25),
  /** Branch that work starts from and pull requests target. Defaults to the one checked out at `start`. */
  baseBranch: z.string().optional(),
  /** Shell command that verifies a change. Without it nothing is verified by running it. */
  testCommand: z.string().min(1).optional(),
  testTimeoutSeconds: z.number().positive().default(600),
  /** Runs the test command in a container. Without it, generated code runs directly on this machine. */
  sandbox: SandboxSchema.optional(),
  maxFixAttempts: z.number().int().min(0).default(3),
  /** Times an independent critic may send a plan or design back before a person sees it. Not used for small work. */
  maxCritiqueRounds: z.number().int().min(0).default(1),
  maxReviewRounds: z.number().int().min(1).default(2),
  /** Times a run may go back to work on CI failures and review comments. */
  maxFollowUps: z.number().int().min(0).default(3),
  /** Skills to leave out, for example because an eval shows that they do not help. */
  disabledSkills: z.array(z.enum(SKILLS)).default([]),
  /** Whether to propose lessons once a pull request is merged or closed. */
  learn: z.boolean().default(true),
  jira: z
    .strictObject({
      /** For runs started from a brief: the project in which to create an epic. Also the project `watch` looks in. */
      projectKey: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
      createIssues: z.boolean().default(true),
      transitions: z
        .strictObject({ start: z.string().optional(), review: z.string().optional(), done: z.string().optional() })
        .default({}),
      /** Jira account ids whose `/sdlc` comments `watch` obeys. */
      approvers: z.array(z.string().min(1)).default([]),
      /** `watch` starts a run for each open issue in the project that has this label. */
      intakeLabel: z.string().regex(/^[\w-]+$/).optional(),
      /** `watch` starts nothing new while this many runs are unfinished. */
      maxOpenRuns: z.number().int().positive().default(3),
    })
    .prefault({}),
});
export type Config = z.infer<typeof ConfigSchema>;

export function parseConfig(raw: unknown): Config {
  const result = ConfigSchema.safeParse(raw);
  if (!result.success) throw new Error(`Invalid ${CONFIG_FILE}:\n${z.prettifyError(result.error)}`);
  return result.data;
}

export function loadConfig(root: string): Config {
  const file = path.join(root, CONFIG_FILE);
  return parseConfig(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
}
