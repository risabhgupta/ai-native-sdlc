import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import * as z from "zod";

export const CONFIG_FILE = "sdlc.config.json";

const ConfigSchema = z.strictObject({
  model: z.string().default("claude-opus-5-5"),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).default("high"),
  /** Shell command that verifies a change. Without it the test stage reports "not configured". */
  testCommand: z.string().min(1).optional(),
  testTimeoutSeconds: z.number().positive().default(600),
  maxFixAttempts: z.number().int().min(0).default(3),
  maxReviewRounds: z.number().int().min(1).default(2),
  jira: z
    .strictObject({
      /** For runs started from a brief: the project in which to create an epic. */
      projectKey: z.string().optional(),
      createIssues: z.boolean().default(true),
      transitions: z
        .strictObject({ start: z.string().optional(), review: z.string().optional() })
        .default({}),
    })
    .default({ createIssues: true, transitions: {} }),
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
