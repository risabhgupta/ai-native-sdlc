import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runCommand } from "../src/sandbox.ts";
import type { SandboxConfig } from "../src/config.ts";
import type { TestResult } from "../src/types.ts";

export const TEST_COMMAND = "npm test";

/**
 * One ticket with a small project to work on. `hidden` holds checks the workflow never sees, and
 * `solution` a reference answer that shows the checks can be met.
 */
export interface Task {
  name: string;
  brief: string;
  directory: string;
}

const ROOT = path.join(import.meta.dirname, "tasks");

export function loadTasks(only: string[] = []): Task[] {
  const names = readdirSync(ROOT).sort();
  const unknown = only.filter((name) => !names.includes(name));
  if (unknown.length > 0) throw new Error(`Unknown task ${unknown.join(", ")}; available: ${names.join(", ")}`);
  return names
    .filter((name) => only.length === 0 || only.includes(name))
    .map((name) => ({ name, directory: path.join(ROOT, name), brief: readFileSync(path.join(ROOT, name, "brief.md"), "utf8") }));
}

/** Copies the task's project into a new git repository outside this one. */
export function setUp(task: Task): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), `sdlc-eval-${task.name}-`)));
  cpSync(path.join(task.directory, "repo"), root, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Eval");
  git("config", "user.email", "eval@example.com");
  git("config", "commit.gpgsign", "false");
  git("add", "-A");
  git("commit", "-q", "-m", "Initial commit");
  return root;
}

export function applySolution(task: Task, root: string): void {
  cpSync(path.join(task.directory, "solution"), root, { recursive: true });
}

/** Runs the hidden checks on the project as it now is. */
export async function grade(task: Task, root: string, sandbox: SandboxConfig | undefined): Promise<TestResult> {
  const hidden = path.join(task.directory, "hidden");
  if (!existsSync(hidden)) throw new Error(`Task ${task.name} has no hidden checks`);
  cpSync(hidden, root, { recursive: true });
  return runCommand(root, "node --test test/hidden.test.js", 120, sandbox);
}
