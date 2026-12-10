import { execFile, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { CONFIG_FILE } from "./config.ts";
import type { ChangeSet, TestResult } from "./types.ts";

const run = promisify(execFile);
const MAX_FILE_BYTES = 200_000;
const MAX_TEST_OUTPUT = 20_000;

// Paths the model may never write: they control git, CI or this tool itself.
const PROTECTED = [/(^|\/)\.git(\/|$)/i, /^\.sdlc(\/|$)/i, /^\.github\/workflows(\/|$)/i, new RegExp(`^${CONFIG_FILE}$`, "i")];
// Never sent to the model or written by it, even when tracked by git.
const SECRET = [/(^|\/)\.env(\.(?!example$)[^/]*)?$/i, /\.(pem|key|p12|pfx|keystore)$/i, /(^|\/)id_(rsa|ecdsa|ed25519)$/i];
// Credentials the project's own tests have no business reading.
const WITHHELD_ENV = /^(ANTHROPIC_|JIRA_|GH_|GITHUB_TOKEN$)/;

export const isSecret = (file: string) => SECRET.some((pattern) => pattern.test(file));

/** A git repository that the workflow reads, edits, tests and commits to. */
export class Workspace {
  readonly root: string;

  private constructor(root: string) {
    this.root = root;
  }

  static async open(directory: string): Promise<Workspace> {
    try {
      const { stdout } = await run("git", ["rev-parse", "--show-toplevel"], { cwd: directory });
      return new Workspace(realpathSync(stdout.trim()));
    } catch {
      throw new Error(`${directory} is not inside a git repository`);
    }
  }

  async git(...args: string[]): Promise<string> {
    const { stdout } = await run("git", args, { cwd: this.root, maxBuffer: 50_000_000 });
    return stdout.trimEnd();
  }

  async listFiles(): Promise<string[]> {
    const output = await this.git("ls-files", "-z");
    return output.split("\0").filter((file) => file && !isSecret(file));
  }

  async assertClean(): Promise<void> {
    if (await this.git("status", "--porcelain")) {
      throw new Error("The working tree has uncommitted changes; commit or stash them, then run `sdlc resume`");
    }
  }

  /** Text of a tracked file, or undefined if it is missing, binary, secret or too large. */
  read(file: string): string | undefined {
    if (isSecret(file)) return undefined;
    const absolute = this.#resolve(file);
    if (!existsSync(absolute) || !statSync(absolute).isFile() || statSync(absolute).size > MAX_FILE_BYTES) {
      return undefined;
    }
    const content = readFileSync(absolute);
    return content.includes(0) ? undefined : content.toString("utf8");
  }

  exists(file: string): boolean {
    return existsSync(this.#resolve(file));
  }

  /** Validates every change before touching the disk, then applies them all in one commit. */
  async applyAndCommit(changeSet: ChangeSet): Promise<void> {
    const targets = changeSet.changes.map((change) => ({ ...change, absolute: this.#writable(change.path) }));
    for (const { path: file } of targets) {
      if (await this.#isIgnored(file)) throw new Error(`Refusing to change ${file}: it is ignored by git`);
    }
    for (const { action, absolute, content } of targets) {
      if (action === "delete") {
        rmSync(absolute, { force: true });
      } else {
        mkdirSync(path.dirname(absolute), { recursive: true });
        writeFileSync(absolute, content);
      }
    }
    // Stage only our own paths; a deleted file that was never tracked has nothing to stage.
    for (const { path: file, absolute } of targets) {
      if (existsSync(absolute) || (await this.git("ls-files", "--", `:(literal)${file}`))) {
        await this.git("add", "-A", "--", `:(literal)${file}`);
      }
    }
    if (await this.git("diff", "--cached", "--name-only")) {
      await this.git("commit", "-q", "-m", changeSet.summary.replace(/\s+/g, " ").trim().slice(0, 100) || "Update");
    }
  }

  async runTests(command: string, timeoutSeconds: number): Promise<TestResult> {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !WITHHELD_ENV.test(name)));
    return new Promise((resolve, reject) => {
      // A separate process group, so a timeout also stops whatever the shell started.
      const child = spawn(command, { cwd: this.root, env, shell: true, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      const collect = (chunk: Buffer) => {
        output = (output + chunk.toString("utf8")).slice(-MAX_TEST_OUTPUT);
      };
      child.stdout.on("data", collect);
      child.stderr.on("data", collect);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      }, timeoutSeconds * 1000);
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (timedOut) output += `\nTimed out after ${timeoutSeconds} seconds`;
        resolve({ status: code === 0 && !timedOut ? "passed" : "failed", command, output });
      });
    });
  }

  async #isIgnored(file: string): Promise<boolean> {
    try {
      await this.git("check-ignore", "-q", "--", file);
      return true;
    } catch (error) {
      if ((error as { code?: unknown }).code === 1) return false;
      throw error;
    }
  }

  #writable(file: string): string {
    const absolute = this.#resolve(file);
    const normalized = path.relative(this.root, absolute).split(path.sep).join("/");
    if (PROTECTED.some((pattern) => pattern.test(normalized)) || isSecret(normalized)) {
      throw new Error(`Refusing to change protected path ${file}`);
    }
    const stats = lstatSync(absolute, { throwIfNoEntry: false });
    if (stats && !stats.isFile()) throw new Error(`Refusing to change ${file}: not a regular file`);
    return absolute;
  }

  /** Absolute path for a repository-relative one, rejecting any escape, including through symlinks. */
  #resolve(file: string): string {
    const absolute = path.resolve(this.root, file);
    const inside = (candidate: string) => candidate.startsWith(this.root + path.sep);
    if (path.isAbsolute(file) || !inside(absolute)) throw new Error(`Path is outside the repository: ${file}`);
    let existing = absolute;
    while (!existsSync(existing)) existing = path.dirname(existing);
    const real = realpathSync(existing);
    if (real !== this.root && !inside(real)) throw new Error(`Path leaves the repository through a symlink: ${file}`);
    return absolute;
  }
}
