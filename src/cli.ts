#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.ts";
import { advance, approve, reject, resume } from "./engine.ts";
import { GitHub } from "./github.ts";
import { JiraClient, jiraCredentialsFromEnv } from "./jira.ts";
import { ClaudeLlm } from "./llm.ts";
import { briefFromIssue, type Context } from "./stages.ts";
import { RunStore } from "./store.ts";
import type { RunState } from "./types.ts";
import { Workspace } from "./workspace.ts";

const USAGE = `sdlc: from a Jira issue or brief to a reviewed pull request

Usage, inside the git repository to change:
  sdlc start --issue PROJ-123       Start from a Jira issue
  sdlc start --brief brief.md       Start from a file
  sdlc start --text "Add ..."       Start from text
  sdlc approve [run]                Approve the waiting stage and continue
  sdlc reject [run] --feedback "…"  Redo the waiting stage with feedback
  sdlc resume [run]                 Retry a failed or interrupted run
  sdlc status [run]                 Show one run
  sdlc list                         List all runs

[run] defaults to the most recent run.`;

const ARTIFACT: Partial<Record<RunState["stage"], string>> = { plan: "plan.md", design: "design.md", review: "review.md" };

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      issue: { type: "string" },
      brief: { type: "string" },
      text: { type: "string" },
      feedback: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, runId, ...extra] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return;
  }
  if (extra.length > 0) throw new Error(`Unexpected argument: ${extra[0]}`);

  const workspace = await Workspace.open(process.cwd());
  const envFile = path.join(workspace.root, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const store = new RunStore(workspace.root);
  const config = loadConfig(workspace.root);
  const jira = () => new JiraClient(jiraCredentialsFromEnv(process.env));
  const contextFor = (state: RunState): Context => ({
    state,
    config,
    workspace,
    llm: new ClaudeLlm(config),
    jira,
    codeHost: new GitHub(),
    save: () => store.save(state),
    log: console.log,
  });

  const report = (state: RunState) => {
    console.log(`\nRun ${state.id}: ${state.stage}, ${state.status.replace("_", " ")}`);
    if (state.jira) console.log(`Jira: ${[state.jira.sourceKey, ...Object.values(state.jira.children)].join(", ")}`);
    if (state.branch) console.log(`Branch: ${state.branch}`);
    if (state.prUrl) console.log(`Pull request: ${state.prUrl}`);
    if (state.status === "failed") console.log(`Error: ${state.error}\nRetry with: sdlc resume ${state.id}`);
    const artifact = ARTIFACT[state.stage];
    if (state.status === "awaiting_approval" && artifact) {
      console.log(`Read ${path.join(store.directory(state.id), artifact)}, then:`);
      console.log(`  sdlc approve ${state.id}\n  sdlc reject ${state.id} --feedback "..."`);
    }
  };
  const drive = async (state: RunState, action: (context: Context) => Promise<void>) => {
    try {
      await action(contextFor(state));
    } finally {
      report(state);
    }
  };

  switch (command) {
    case "start": {
      const sources = [values.issue, values.brief, values.text].filter((value) => value !== undefined);
      if (sources.length !== 1 || runId) throw new Error("start needs exactly one of --issue, --brief or --text");
      // Find missing credentials now rather than after the plan has been approved.
      if (config.jira.projectKey && config.jira.createIssues) jiraCredentialsFromEnv(process.env);
      const brief = values.issue
        ? await briefFromIssue(jira(), values.issue)
        : values.brief
          ? readFileSync(values.brief, "utf8")
          : (values.text ?? "");
      if (!brief.trim()) throw new Error("The brief is empty");
      await drive(store.create(brief, values.issue), advance);
      break;
    }
    case "approve":
      await drive(store.load(runId), approve);
      break;
    case "reject": {
      const { feedback } = values;
      if (!feedback) throw new Error("reject needs --feedback");
      await drive(store.load(runId), (context) => reject(context, feedback));
      break;
    }
    case "resume":
      await drive(store.load(runId), resume);
      break;
    case "status":
      report(store.load(runId));
      break;
    case "list":
      for (const id of store.list()) {
        const { stage, status, plan } = store.load(id);
        console.log(`${id}  ${stage}  ${status}  ${plan?.title ?? ""}`);
      }
      break;
    default:
      throw new Error(`Unknown command: ${command}\n\n${USAGE}`);
  }
}

main().catch((error: unknown) => {
  console.error(`\nError: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
