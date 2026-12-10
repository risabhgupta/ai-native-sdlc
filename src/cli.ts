#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.ts";
import type { Context } from "./context.ts";
import { diagnose } from "./doctor.ts";
import { advance, approve, reject, resume } from "./engine.ts";
import { followUp } from "./followup.ts";
import { GitHub } from "./github.ts";
import { JiraClient, jiraCredentialsFromEnv } from "./jira.ts";
import { ClaudeLlm } from "./llm.ts";
import { artifactOf, costLine, costTable } from "./render.ts";
import { briefFromIssue } from "./stages.ts";
import { RunStore } from "./store.ts";
import type { RunState } from "./types.ts";
import { assertWithinBudget, recordUsage } from "./usage.ts";
import { assertWatchable, tick } from "./watch.ts";
import { Workspace } from "./workspace.ts";

const USAGE = `sdlc: from a Jira issue or brief to a reviewed pull request

Usage, inside the git repository to change:
  sdlc doctor                       Check that everything a run needs is set up
  sdlc start --issue PROJ-123       Start from a Jira issue
  sdlc start --brief brief.md       Start from a file
  sdlc start --text "Add ..."       Start from text
  sdlc approve [run]                Approve the waiting stage and continue
  sdlc reject [run] --feedback "…"  Redo the waiting stage with feedback
  sdlc resume [run] [--feedback …]  Retry a failed or interrupted run
  sdlc followup [run]               Act on CI failures and review comments
  sdlc watch [--once]               Do all of this from Jira comments
  sdlc status [run]                 Show one run and what it cost
  sdlc list                         List all runs

Options:
  --mode quick|full|auto   With start, or when approving a plan. quick skips the
                           separate design; auto (default) decides by size
  --interval SECONDS       Pause between passes of watch (default 60)

[run] defaults to the most recent run.`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      issue: { type: "string" },
      brief: { type: "string" },
      text: { type: "string" },
      feedback: { type: "string" },
      mode: { type: "string" },
      interval: { type: "string" },
      once: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, runId, ...extra] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return;
  }
  if (extra.length > 0) throw new Error(`Unexpected argument: ${extra[0]}`);
  const mode = parseMode(values.mode);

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
    llm: new ClaudeLlm(config, {
      beforeRequest: () => assertWithinBudget(state, config.maxCostUsd),
      onUsage: (model, tokens) => {
        recordUsage(state, model, tokens);
        store.save(state);
      },
    }),
    jira,
    codeHost: new GitHub(),
    save: () => store.save(state),
    log: console.log,
  });

  const report = (state: RunState) => {
    console.log(`\nRun ${state.id}: ${state.stage}, ${state.outcome ?? state.status.replace("_", " ")}`);
    if (state.jira) console.log(`Jira: ${[state.jira.sourceKey, ...Object.values(state.jira.children)].join(", ")}`);
    if (state.branch) console.log(`Branch: ${state.branch}`);
    if (state.prUrl) console.log(`Pull request: ${state.prUrl}`);
    console.log(`Cost so far: ${costLine(state)}`);
    if (state.status === "failed") console.log(`Error: ${state.error}\nRetry with: sdlc resume ${state.id}`);
    const artifact = artifactOf(state);
    if (state.status === "awaiting_approval" && artifact) {
      console.log(`Read ${path.join(store.directory(state.id), artifact.name)}, then:`);
      console.log(`  sdlc approve ${state.id}\n  sdlc reject ${state.id} --feedback "..."`);
    }
  };
  const drive = async (load: () => RunState, action: (context: Context) => Promise<unknown>) => {
    await store.exclusively(async () => {
      const state = load();
      try {
        await action(contextFor(state));
      } finally {
        report(state);
      }
    });
  };
  /** The configured base branch, or the current one, looking through a run's own branch to what it is based on. */
  const findBaseBranch = async () => {
    if (config.baseBranch) return config.baseBranch;
    const current = await workspace.currentBranch();
    if (!current) throw new Error("Check out the branch the pull request should target, or set `baseBranch`");
    return store.list().map((id) => store.load(id)).find(({ branch }) => branch === current)?.baseBranch ?? current;
  };

  switch (command) {
    case "doctor":
      if (!(await diagnose(workspace, config, jira, console.log))) process.exitCode = 1;
      break;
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
      const baseBranch = await findBaseBranch();
      await drive(() => store.create({ brief, baseBranch, mode: mode ?? "auto", jiraKey: values.issue }), advance);
      break;
    }
    case "approve":
      await drive(() => store.load(runId), (context) => approve(context, mode));
      break;
    case "reject": {
      const { feedback } = values;
      if (!feedback) throw new Error("reject needs --feedback");
      await drive(() => store.load(runId), (context) => reject(context, feedback));
      break;
    }
    case "resume":
      await drive(() => store.load(runId), (context) => resume(context, values.feedback));
      break;
    case "followup":
      await drive(() => store.load(runId), async (context) => {
        if (!(await followUp(context))) console.log("Nothing to follow up on");
      });
      break;
    case "watch": {
      assertWatchable(config);
      const seconds = Number(values.interval ?? 60);
      if (!(seconds >= 10)) throw new Error("--interval must be at least 10 seconds");
      const watcher = { config, store, workspace, jira: jira(), baseBranch: await findBaseBranch(), contextFor, log: console.log };
      for (;;) {
        // Released between passes, so the command line stays usable.
        await store.exclusively(() => tick(watcher)).catch((error: unknown) => {
          if (values.once) throw error;
          console.error(error instanceof Error ? error.message : String(error));
        });
        if (values.once) break;
        await sleep(seconds * 1000);
      }
      break;
    }
    case "status": {
      const state = store.load(runId);
      report(state);
      if (state.usage.length > 0) console.log(costTable(state));
      break;
    }
    case "list":
      for (const id of store.list()) {
        const state = store.load(id);
        console.log(`${id}  ${state.stage}  ${state.outcome ?? state.status}  ${costLine(state)}  ${state.plan?.title ?? ""}`);
      }
      break;
    default:
      throw new Error(`Unknown command: ${command}\n\n${USAGE}`);
  }
}

function parseMode(value: string | undefined): RunState["mode"] | undefined {
  if (value === undefined || value === "quick" || value === "full" || value === "auto") return value;
  throw new Error("--mode must be quick, full or auto");
}

main().catch((error: unknown) => {
  console.error(`\nError: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
