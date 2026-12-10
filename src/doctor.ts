import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describeLogin } from "./claude-code.ts";
import type { Config } from "./config.ts";
import type { Jira } from "./jira.ts";
import { createClient } from "./llm.ts";
import { runCommand } from "./sandbox.ts";
import type { Workspace } from "./workspace.ts";

const run = promisify(execFile);

/** Checks everything a run depends on, without spending tokens or changing anything. Returns whether all is well. */
export async function diagnose(workspace: Workspace, config: Config, jira: () => Jira, log: (message: string) => void): Promise<boolean> {
  let healthy = true;
  const check = async (name: string, action: () => Promise<string>) => {
    try {
      log(`ok    ${name}: ${await action()}`);
    } catch (error) {
      healthy = false;
      const { stderr, message } = error as { stderr?: string; message?: string };
      log(`FAIL  ${name}: ${(stderr?.trim() || message || String(error)).split("\n")[0]}`);
    }
  };
  await check("Git", async () => {
    await workspace.head();
    return `on branch ${await workspace.currentBranch()}`;
  });
  await check("GitHub", async () => {
    await run("gh", ["auth", "status"], { cwd: workspace.root });
    return (await run("gh", ["repo", "view", "--json", "url", "--jq", ".url"], { cwd: workspace.root })).stdout.trim();
  });
  await check("Claude", async () => {
    if (config.backend === "claude-code") return describeLogin();
    return (await createClient({ maxRetries: 0 }).models.retrieve(config.model)).display_name;
  });
  const usesJira = Boolean(config.jira.projectKey || process.env["JIRA_BASE_URL"]);
  if (usesJira) {
    await check("Jira", async () => {
      const { displayName, accountId } = await jira().myself();
      return `${displayName}, account id ${accountId}`;
    });
  } else {
    log("note  Jira: not configured");
  }
  if (!config.testCommand) {
    log("note  Tests: no testCommand is configured, so changes will not be verified by running anything");
  } else {
    if (!config.sandbox) log("note  Sandbox: not configured, so generated code will run directly on this machine");
    await check(config.sandbox ? "Tests in the sandbox" : "Tests", async () => {
      const { status, output } = await runCommand(workspace.root, config.testCommand ?? "", config.testTimeoutSeconds, config.sandbox);
      if (status === "failed") throw new Error(`${config.testCommand} fails: ${output.trim().split("\n").slice(-3).join(" | ")}`);
      return `${config.testCommand} passes`;
    });
  }
  return healthy;
}
