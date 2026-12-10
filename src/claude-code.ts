import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import * as z from "zod";
import type { Config } from "./config.ts";
import type { GenerateRequest, Llm, LlmHooks } from "./llm.ts";
import { SERVER_NAME, serveTools } from "./tool-server.ts";

const run = promisify(execFile);
const SESSION_TIMEOUT_MS = 60 * 60_000;

// An API key would take the place of the login, the other credentials are none of Claude Code's business,
// and the rest describes the Claude Code session that this process itself may be running in.
const WITHHELD_ENV =
  /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|WORKSPACE_ID)|JIRA_.*|CLAUDECODE|CLAUDE_(PID|EFFORT)|CLAUDE_CODE_(SESSION|CHILD|MESSAGING|ENTRYPOINT|EXECPATH|TUI).*)$/;

export const claudeCodeEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !WITHHELD_ENV.test(name)));

const ResultSchema = z.object({
  is_error: z.boolean(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  modelUsage: z
    .record(
      z.string(),
      z.object({
        inputTokens: z.number(),
        outputTokens: z.number(),
        cacheReadInputTokens: z.number(),
        cacheCreationInputTokens: z.number(),
        costUSD: z.number(),
      }),
    )
    .default({}),
});

/** Launches a Claude Code session for each step, with the login of whoever runs it. Needs no API key. */
export class ClaudeCodeLlm implements Llm {
  readonly #config: Pick<Config, "model" | "effort">;
  readonly #hooks: LlmHooks;
  readonly #executable: string;

  constructor(config: Pick<Config, "model" | "effort">, hooks: LlmHooks, executable = "claude") {
    this.#config = config;
    this.#hooks = hooks;
    this.#executable = executable;
  }

  async generate<T>({ label, system, prompt, schema, tools = [] }: GenerateRequest<T>): Promise<T> {
    this.#hooks.beforeRequest();
    const directory = mkdtempSync(path.join(tmpdir(), "sdlc-session-"));
    const server = await serveTools(tools);
    try {
      const file = (name: string, content: string) => {
        writeFileSync(path.join(directory, name), content, { mode: 0o600 });
        return path.join(directory, name);
      };
      // Started in an empty folder without built-in tools, settings or CLAUDE.md, so that a step
      // can do no more and knows no more than this workflow gives it.
      const workDirectory = path.join(directory, "empty");
      mkdirSync(workDirectory);
      const output = await this.#launch(label, workDirectory, prompt, [
        "--print",
        "--output-format", "json",
        "--json-schema", JSON.stringify(jsonSchema(schema)),
        "--system-prompt-file", file("system.md", system),
        "--model", this.#config.model,
        "--effort", this.#config.effort,
        "--restricted",
        "--setting-sources", "",
        "--tools", "",
        "--strict-mcp-config",
        "--mcp-config", file("mcp.json", JSON.stringify(server.config)),
        "--allowedTools", `mcp__${SERVER_NAME}`,
        "--permission-mode", "dontAsk",
        "--disable-slash-commands",
        "--no-session-persistence",
      ]);
      for (const [model, usage] of Object.entries(output.modelUsage)) {
        this.#hooks.onUsage(
          model,
          {
            inputTokens: usage.inputTokens,
            cacheReadTokens: usage.cacheReadInputTokens,
            cacheWriteTokens: usage.cacheCreationInputTokens,
            outputTokens: usage.outputTokens,
          },
          usage.costUSD,
        );
      }
      if (output.is_error || output.structured_output === undefined) {
        throw new Error(`${label}: the Claude Code session gave no answer. ${(output.result ?? "").slice(0, 1_000)}`.trim());
      }
      const parsed = schema.safeParse(output.structured_output);
      if (!parsed.success) throw new Error(`${label}: unexpected response\n${z.prettifyError(parsed.error)}`);
      return parsed.data;
    } finally {
      await server.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }

  #launch(label: string, cwd: string, prompt: string, args: string[]): Promise<z.infer<typeof ResultSchema>> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.#executable, args, { cwd, env: claudeCodeEnv(), stdio: ["pipe", "pipe", "pipe"], timeout: SESSION_TIMEOUT_MS });
      const stop = () => child.kill();
      process.once("exit", stop);
      let output = "";
      let errors = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => (errors += chunk));
      child.on("error", (error: NodeJS.ErrnoException) => {
        process.off("exit", stop);
        reject(error.code === "ENOENT" ? new Error("Claude Code is not installed: https://code.claude.com/docs/en/setup") : error);
      });
      child.on("close", (code, signal) => {
        process.off("exit", stop);
        // Failures inside a session are also reported as a result, with a non-zero exit code.
        try {
          resolve(ResultSchema.parse(JSON.parse(output)));
        } catch {
          const details = (errors.trim() || output.trim()).slice(-1_000);
          reject(new Error(`${label}: the Claude Code session ended unexpectedly (${signal ?? `exit code ${code}`}). ${details}`.trim()));
        }
      });
      // The session may end before it has read everything. Its exit code tells why.
      child.stdin.on("error", () => {});
      child.stdin.end(prompt);
    });
  }
}

function jsonSchema(schema: z.ZodType): object {
  const { $schema: _, ...rest } = z.toJSONSchema(schema);
  return rest;
}

/** Describes the login sessions will use. Throws if there is none. */
export async function describeLogin(): Promise<string> {
  const { stdout } = await run("claude", ["auth", "status"], { env: claudeCodeEnv() }).catch((error: NodeJS.ErrnoException & { stdout?: string }) => {
    if (error.code === "ENOENT") throw new Error("Claude Code is not installed: https://code.claude.com/docs/en/setup");
    // Exits with an error when signed out, but still prints the status.
    return { stdout: error.stdout ?? "" };
  });
  const status = z
    .object({ loggedIn: z.boolean(), authMethod: z.string().nullish(), subscriptionType: z.string().nullish() })
    .safeParse(JSON.parse(stdout || "{}"));
  if (!status.success || !status.data.loggedIn) throw new Error("Claude Code is not signed in. Run `claude auth login`");
  const { authMethod, subscriptionType } = status.data;
  return `Claude Code, signed in with ${authMethod ?? "an account"}${subscriptionType ? ` (${subscriptionType} plan)` : ""}`;
}
