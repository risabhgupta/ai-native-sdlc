import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseConfig } from "../src/config.ts";
import type { PullRequest } from "../src/github.ts";
import type { CreateIssue, Jira, JiraIssue } from "../src/jira.ts";
import type { Context } from "../src/stages.ts";
import { RunStore } from "../src/store.ts";
import type { ChangeSet, Review, RunState } from "../src/types.ts";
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
  changes: [{ path: file, action: "write", content }],
});

export const plan = {
  title: "Add a greeting",
  summary: "Greets people",
  goals: ["Greet"],
  nonGoals: [],
  stories: [
    { title: "Greet by name", description: "Say hello", acceptanceCriteria: ["Says hello"] },
    { title: "Handle no name", description: "Say hi", acceptanceCriteria: ["Says hi"] },
  ],
  risks: [],
  openQuestions: [],
};
export const design = {
  overview: "One file",
  decisions: [],
  files: [{ path: "greet.txt", action: "create", purpose: "The greeting" }],
  testStrategy: "Check the file",
  rollout: "None",
};
export const approved: Review = { summary: "Good", findings: [], acceptanceCriteria: [{ criterion: "Says hello", met: true, evidence: "greet.txt" }] };
export const blocked: Review = {
  summary: "Bad",
  findings: [{ severity: "blocking", path: "greet.txt", issue: "Wrong", suggestion: "Fix" }],
  acceptanceCriteria: [],
};
export const delivery = { title: "Add a greeting", summary: "Adds it", releaseNotes: ["Greets you"] };

export class FakeJira implements Jira {
  created: CreateIssue[] = [];
  comments: string[] = [];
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
  async comment(_key: string, text: string): Promise<void> {
    this.comments.push(text);
  }
  async transition(_key: string, name: string): Promise<boolean> {
    this.moves.push(name);
    return true;
  }
}

export interface Harness {
  context: Context;
  root: string;
  jira: FakeJira;
  prompts: { label: string; prompt: string }[];
  pullRequests: PullRequest[];
  saved: () => RunState;
}

/** A run whose model gives the scripted responses in order. */
export async function harness(options: {
  responses: unknown[];
  config?: unknown;
  jiraKey?: string;
  files?: Record<string, string>;
}): Promise<Harness> {
  const root = createRepo(options.files);
  const workspace = await Workspace.open(root);
  const store = new RunStore(root);
  const state = store.create("Add a greeting", options.jiraKey);
  const jira = new FakeJira();
  const prompts: Harness["prompts"] = [];
  const pullRequests: PullRequest[] = [];
  const responses = [...options.responses];
  const context: Context = {
    state,
    config: parseConfig(options.config ?? {}),
    workspace,
    llm: {
      async generate({ label, prompt, schema }) {
        prompts.push({ label, prompt });
        if (responses.length === 0) throw new Error(`Unexpected model call: ${label}`);
        const response = responses.shift();
        if (response instanceof Error) throw response;
        return schema.parse(response);
      },
    },
    jira: () => jira,
    codeHost: {
      async publish(_workspace, pullRequest) {
        pullRequests.push(pullRequest);
        return "https://github.com/example/demo/pull/1";
      },
    },
    save: () => store.save(state),
    log: () => {},
  };
  return { context, root, jira, prompts, pullRequests, saved: () => store.load(state.id) };
}
