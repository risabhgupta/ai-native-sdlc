import type { Config } from "./config.ts";
import type { Context } from "./context.ts";
import { advance, approve, reject, resume } from "./engine.ts";
import { followUp } from "./followup.ts";
import type { Jira } from "./jira.ts";
import { artifactOf } from "./render.ts";
import { briefFromIssue } from "./stages.ts";
import type { RunStore } from "./store.ts";
import type { RunState } from "./types.ts";
import type { Workspace } from "./workspace.ts";

const MAX_COMMENT = 25_000;

export interface Watcher {
  config: Config;
  store: RunStore;
  workspace: Workspace;
  jira: Jira;
  baseBranch: string;
  contextFor: (state: RunState) => Context;
  log: (message: string) => void;
}

/** Refuses settings under which strangers' tickets could do harm. */
export function assertWatchable({ sandbox, testCommand, jira }: Config): void {
  if (testCommand && !sandbox) throw new Error("watch acts on tickets unattended, so it needs a `sandbox` for the test command");
  if (jira.approvers.length === 0) {
    throw new Error("watch needs `jira.approvers`, the Jira account ids whose /sdlc comments it obeys. Run `sdlc doctor` to see yours");
  }
  if (jira.intakeLabel && !jira.projectKey) throw new Error("`jira.intakeLabel` needs `jira.projectKey`");
}

/** One pass: follow up on every run, then start new ones. A failure in one run does not stop the others. */
export async function tick(watcher: Watcher): Promise<void> {
  const { store, log, contextFor } = watcher;
  const attempt = async (id: string, action: () => Promise<void>) => {
    try {
      await action();
    } catch (error) {
      log(`${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  for (const id of store.list()) {
    await attempt(id, async () => {
      const context = contextFor(store.load(id));
      try {
        await attend(watcher, context);
      } finally {
        // A run that has just stopped says so in Jira right away.
        await ask(watcher, context);
      }
    });
  }
  await attempt("intake", () => takeIn(watcher, attempt));
}

async function attend(watcher: Watcher, context: Context): Promise<void> {
  const { state } = context;
  if (state.status === "done") {
    if (state.prUrl && !state.outcome) await followUp(context);
  } else if (state.status === "ready") {
    await resume(context);
  } else if (state.jira?.requestCommentId) {
    await obey(watcher, context);
  }
}

const waits = ({ status }: RunState) => status === "awaiting_approval" || status === "failed";

/** Posts what the run needs a decision on, unless that has been done. */
async function ask({ jira }: Watcher, { state, save }: Context): Promise<void> {
  if (!state.jira || state.jira.requestCommentId || !waits(state)) return;
  const artifact = artifactOf(state);
  const text =
    state.status === "failed"
      ? `# Stopped during ${state.stage}\n${(state.error ?? "").slice(0, 2_000)}\n\nTo retry, reply with a comment that says: /sdlc resume. You can add guidance after it.`
      : `${(artifact?.content ?? "").slice(0, MAX_COMMENT)}\n\nTo accept this ${state.stage}, reply with a comment that says: /sdlc approve\nTo change it: /sdlc reject, followed by what should be different`;
  state.jira.requestCommentId = await jira.comment(state.jira.sourceKey, text);
  save();
}

/** Acts on the first command that an approver gave after the run asked. */
async function obey({ config, jira, log }: Watcher, context: Context): Promise<void> {
  const { state, save } = context;
  if (!state.jira) return;
  const recent = await jira.recentComments(state.jira.sourceKey);
  const asked = recent.findIndex(({ id }) => id === state.jira?.requestCommentId);
  if (asked === -1) {
    // The request was deleted or buried. Without it there is no telling which comments answer it, so ask again.
    delete state.jira.requestCommentId;
    save();
    return;
  }
  for (const { authorIds, text } of recent.slice(0, asked).reverse()) {
    const command = /^\s*\/sdlc\s+(approve|reject|resume)\b\s*([\s\S]*)$/i.exec(text);
    if (!command) continue;
    if (!authorIds.every((id) => config.jira.approvers.includes(id))) {
      log(`${state.id}: ignored a command from an account that is not an approver`);
      continue;
    }
    const verb = command[1]?.toLowerCase();
    const rest = command[2]?.trim() ?? "";
    log(`${state.id}: ${verb} from Jira`);
    if (state.status === "failed" && verb === "resume") return resume(context, rest);
    if (state.status === "awaiting_approval" && verb === "approve") return approve(context, state.stage === "plan" ? parseMode(rest) : undefined);
    if (state.status === "awaiting_approval" && verb === "reject" && rest) return reject(context, rest);
    state.jira.requestCommentId = await jira.comment(
      state.jira.sourceKey,
      state.status === "failed"
        ? "The run has stopped, so only this is possible: /sdlc resume, optionally followed by guidance"
        : "Possible replies: /sdlc approve, or /sdlc reject followed by what should be different",
    );
    save();
    return;
  }
}

const parseMode = (text: string) => (text === "quick" || text === "full" ? text : undefined);

async function takeIn(
  { config, store, workspace, jira, baseBranch, contextFor, log, ...rest }: Watcher,
  attempt: (id: string, action: () => Promise<void>) => Promise<void>,
): Promise<void> {
  const { projectKey, intakeLabel, maxOpenRuns } = config.jira;
  if (!projectKey || !intakeLabel) return;
  const runs = store.list().map((id) => store.load(id));
  const known = new Set(runs.map((run) => run.jira?.sourceKey));
  let open = runs.filter(({ status }) => status !== "done").length;
  if (open >= maxOpenRuns) return;
  const keys = await jira.search(`project = "${projectKey}" AND labels = "${intakeLabel}" AND statusCategory != Done ORDER BY created ASC`);
  for (const key of keys.filter((candidate) => !known.has(candidate))) {
    if (open >= maxOpenRuns) return;
    await attempt(key, async () => {
      const state = store.create({ brief: await briefFromIssue(jira, key), baseBranch, jiraKey: key });
      open += 1;
      log(`${state.id}: started from ${key}`);
      const context = contextFor(state);
      try {
        await updateBase(workspace, baseBranch, log);
        await advance(context);
      } finally {
        await ask({ config, store, workspace, jira, baseBranch, contextFor, log, ...rest }, context);
      }
    });
  }
}

async function updateBase(workspace: Workspace, baseBranch: string, log: (message: string) => void): Promise<void> {
  if ((await workspace.currentBranch()) !== baseBranch) {
    await workspace.assertClean();
    await workspace.git("switch", baseBranch);
  }
  await workspace.git("pull", "--ff-only", "--quiet").catch(() => log(`Warning: could not update ${baseBranch} from the remote`));
}
