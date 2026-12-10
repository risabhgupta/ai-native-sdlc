import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseConfig } from "../src/config.ts";
import type { Context } from "../src/context.ts";
import type { PullRequest, PullRequestStatus } from "../src/github.ts";
import type { CreateIssue, Jira, JiraComment, JiraIssue } from "../src/jira.ts";
import type { LlmTool } from "../src/llm.ts";
import { RunStore } from "../src/store.ts";
import { Skills } from "../src/skills.ts";
import type { ChangeSet, Plan, Review, RunState } from "../src/types.ts";
import { Workspace } from "../src/workspace.ts";

export function createRepo(files: Record<string, string> = { "README.md": "# Demo\n" }): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "sdlc-test-")));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("config", "commit.gpgsign", "false");
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(root, file), content);
  git("add", "-A");
  git("commit", "-q", "-m", "Initial commit");
  return root;
}

export const write = (file: string, content: string, summary = `Write ${file}`): ChangeSet => ({
  summary,
  changes: [{ path: file, action: "write", content, edits: [] }],
});
export const nothing: ChangeSet = { summary: "", changes: [] };

export const plan: Plan = {
  title: "Add a greeting",
  summary: "Greets people",
  size: "standard",
  approach: "Write greet.txt",
  goals: ["Greet"],
  nonGoals: [],
  stories: [
    { title: "Greet by name", description: "Say hello", acceptanceCriteria: ["Says hello"] },
    { title: "Handle no name", description: "Say hi", acceptanceCriteria: ["Says hi"] },
  ],
  risks: [],
  openQuestions: [],
};
export const smallPlan: Plan = { ...plan, size: "small", stories: plan.stories.slice(0, 1) };
export const design = {
  overview: "One file",
  decisions: [],
  interfaces: "greet.txt holds the greeting",
  files: [{ path: "greet.txt", action: "create", purpose: "The greeting" }],
  testStrategy: "Check the file",
  rollout: "None",
};

/** Runs every *.check script. The repository starts with one that passes. */
export const testCommand = "for f in *.check; do sh $f || { echo FAILED $f; exit 1; }; done";
export const checkedRepo = { "README.md": "# Demo\n", "existing.check": "true\n" };
export const acceptance = {
  files: [
    { story: 1, path: "story1.check", content: "grep -q hello greet.txt # secret-one\n" },
    { story: 2, path: "story2.check", content: "grep -q hi-there greet.txt # secret-two\n" },
  ],
};
export const approved: Review = { summary: "Good", findings: [], acceptanceCriteria: [{ criterion: "Says hello", met: true, evidence: "greet.txt" }] };
export const blocked: Review = {
  summary: "Bad",
  findings: [{ severity: "blocking", path: "greet.txt", issue: "Wrong", suggestion: "Fix" }],
  acceptanceCriteria: [],
};
export const confirmed = { checks: [{ finding: 1, confirmed: true, reason: "Followed the code" }] };
export const refuted = { checks: [{ finding: 1, confirmed: false, reason: "The caller rules it out" }] };
export const delivery = { title: "Add a greeting", summary: "Adds it", releaseNotes: ["Greets you"] };

export class FakeJira implements Jira {
  created: CreateIssue[] = [];
  /** Oldest first. */
  comments: JiraComment[] = [];
  labelled: string[] = [];
  moves: string[] = [];
  failCreateAt: number | undefined;
  hierarchyLevel = 1;

  async getIssue(key: string): Promise<JiraIssue> {
    return {
      key,
      fields: {
        summary: "Add a greeting",
        description: "Please",
        project: { key: "DEMO" },
        issuetype: { name: "Type", hierarchyLevel: this.hierarchyLevel, subtask: this.hierarchyLevel < 0 },
      },
    };
  }
  async createIssue(issue: CreateIssue): Promise<string> {
    if (this.created.length === this.failCreateAt) {
      this.failCreateAt = undefined;
      throw new Error("Jira is down");
    }
    this.created.push(issue);
    return `DEMO-${100 + this.created.length}`;
  }
  async comment(_key: string, text: string): Promise<string> {
    return this.say("bot", text);
  }
  say(author: string, text: string, editor = author): string {
    const id = String(this.comments.length + 1);
    this.comments.push({ id, authorIds: [author, editor], text });
    return id;
  }
  async recentComments(): Promise<JiraComment[]> {
    return [...this.comments].reverse();
  }
  async search(): Promise<string[]> {
    return this.labelled;
  }
  async myself() {
    return { accountId: "bot", displayName: "Bot" };
  }
  async transition(_key: string, name: string): Promise<boolean> {
    this.moves.push(name);
    return true;
  }
}

export interface Harness {
  context: Context;
  contextFor: (state: RunState) => Context;
  store: RunStore;
  root: string;
  jira: FakeJira;
  prompts: { label: string; system: string; prompt: string; tools: LlmTool[] }[];
  pullRequests: PullRequest[];
  pushes: string[];
  pullRequestStatus: PullRequestStatus;
  respond: (...responses: unknown[]) => void;
  saved: () => RunState;
  git: (...args: string[]) => string;
}

/** A run whose model gives the scripted responses in order. */
export async function harness(options: {
  responses: unknown[];
  config?: unknown;
  jiraKey?: string;
  mode?: RunState["mode"];
  files?: Record<string, string>;
}): Promise<Harness> {
  const root = createRepo(options.files);
  const workspace = await Workspace.open(root);
  const store = new RunStore(root);
  const state = store.create({ brief: "Add a greeting", baseBranch: "main", jiraKey: options.jiraKey, mode: options.mode ?? "auto" });
  const jira = new FakeJira();
  const responses = [...options.responses];
  const result: Omit<Harness, "context" | "contextFor"> = {
    store,
    root,
    jira,
    prompts: [],
    pullRequests: [],
    pushes: [],
    pullRequestStatus: { state: "OPEN", headSha: "sha", checksPending: false, failedChecks: [], requests: [] },
    respond: (...more) => responses.push(...more),
    saved: () => store.load(state.id),
    git: (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim(),
  };
  const contextFor = (run: RunState): Context => ({
    state: run,
    // The critic has tests of its own.
    config: parseConfig({ maxCritiqueRounds: 0, ...(options.config as object) }),
    workspace,
    llm: {
      async generate({ label, system, prompt, schema, tools = [] }) {
        result.prompts.push({ label, system, prompt, tools });
        if (responses.length === 0) throw new Error(`Unexpected model call: ${label}`);
        const response = responses.shift();
        if (response instanceof Error) throw response;
        return schema.parse(typeof response === "function" ? await response(tools) : response);
      },
    },
    skills: new Skills(root),
    jira: () => jira,
    codeHost: {
      async publish(_workspace, pullRequest) {
        result.pullRequests.push(pullRequest);
        return "https://github.com/example/demo/pull/1";
      },
      async push(_workspace, branch) {
        result.pushes.push(branch);
      },
      inspect: async () => result.pullRequestStatus,
    },
    save: () => store.save(run),
    log: () => {},
  });
  return { ...result, context: contextFor(state), contextFor };
}
