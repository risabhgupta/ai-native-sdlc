import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { isProtected, isSecret } from "./protection.ts";
import type { ChangeSet } from "./types.ts";

const run = promisify(execFile);
const MAX_FILE_BYTES = 200_000;

/** A proposed change that cannot be applied. The message tells the model what to do differently. */
export class ChangeRejected extends Error {}

/** A git repository that the workflow reads, edits and commits to. */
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
    // Hooks such as a pre-commit test run would execute generated code outside the sandbox.
    const { stdout } = await run("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: this.root, maxBuffer: 50_000_000 });
    return stdout.trimEnd();
  }

  head(): Promise<string> {
    return this.git("rev-parse", "HEAD");
  }

  currentBranch(): Promise<string> {
    return this.git("branch", "--show-current");
  }

  async listFiles(): Promise<string[]> {
    const output = await this.git("ls-files", "-z");
    return output.split("\0").filter((file) => file && !isSecret(file));
  }

  /** Untracked files are fine: git refuses to overwrite them, and only our own paths are ever committed. */
  async assertClean(): Promise<void> {
    if (await this.git("status", "--porcelain", "--untracked-files=no")) {
      throw new Error("The working tree has uncommitted changes; commit or stash them, then run `sdlc resume`");
    }
  }

  /** Text of a file, or undefined if it is missing, binary, secret or too large. */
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

  /**
   * Validates every change before touching the disk, then applies them all in one commit.
   * `seen` holds the files whose full content the model has read, and `reserved` those it may not touch.
   */
  async applyAndCommit(changeSet: ChangeSet, { seen, reserved = [] }: { seen?: Set<string>; reserved?: string[] } = {}): Promise<void> {
    const contents = new Map<string, string | null>();
    for (const { path: file, action, content, edits } of changeSet.changes) {
      await this.assertWritable(file);
      if (reserved.includes(file)) throw new ChangeRejected(`${file} is reserved for the acceptance tests; leave it alone`);
      const current = contents.has(file) ? (contents.get(file) ?? undefined) : this.read(file);
      if (action === "delete") {
        contents.set(file, null);
      } else if (action === "write") {
        // Replacing a file the model has not read would silently drop whatever is in it.
        if (seen && !seen.has(file) && !contents.has(file) && this.exists(file)) {
          throw new ChangeRejected(`${file} exists and you have not read it in full; read it first, or use edit`);
        }
        contents.set(file, content);
      } else {
        if (current === undefined) throw new ChangeRejected(`Cannot edit ${file}: it does not exist or is not readable text`);
        contents.set(file, applyEdits(file, current, edits));
      }
    }
    await this.#commit(contents, changeSet.summary);
  }

  async commitFiles(files: { path: string; content: string }[], summary: string): Promise<void> {
    for (const file of files) await this.assertWritable(file.path);
    await this.#commit(new Map(files.map(({ path: file, content }) => [file, content])), summary);
  }

  /** Runs `action` with files temporarily replaced, or removed where the content is null. */
  async withFiles<T>(files: Map<string, string | null>, action: () => Promise<T>): Promise<T> {
    for (const file of files.keys()) await this.assertWritable(file);
    const before = new Map([...files.keys()].map((file) => [file, this.exists(file) ? readFileSync(this.#resolve(file), "utf8") : null]));
    try {
      this.#write(files);
      return await action();
    } finally {
      this.#write(before);
    }
  }

  async assertWritable(file: string): Promise<void> {
    const absolute = this.#resolve(file);
    const normalized = path.relative(this.root, absolute).split(path.sep).join("/");
    if (normalized !== file) throw new ChangeRejected(`Write the path as ${normalized}, not ${file}`);
    if (isProtected(file) || isSecret(file)) {
      throw new ChangeRejected(`Refusing to change protected path ${file}: only a person may edit it`);
    }
    const stats = lstatSync(absolute, { throwIfNoEntry: false });
    if (stats && !stats.isFile()) throw new ChangeRejected(`Refusing to change ${file}: not a regular file`);
    if (await this.#isIgnored(file)) throw new ChangeRejected(`Refusing to change ${file}: it is ignored by git`);
  }

  async #commit(contents: Map<string, string | null>, summary: string): Promise<void> {
    this.#write(contents);
    // Stage only our own paths; a deleted file that was never tracked has nothing to stage.
    for (const file of contents.keys()) {
      if (this.exists(file) || (await this.git("ls-files", "--", `:(literal)${file}`))) {
        await this.git("add", "-A", "--", `:(literal)${file}`);
      }
    }
    if (await this.git("diff", "--cached", "--name-only")) {
      await this.git("commit", "-q", "-m", summary.replace(/\s+/g, " ").trim().slice(0, 100) || "Update");
    }
  }

  #write(contents: Map<string, string | null>): void {
    for (const [file, content] of contents) {
      const absolute = this.#resolve(file);
      if (content === null) {
        rmSync(absolute, { force: true });
      } else {
        mkdirSync(path.dirname(absolute), { recursive: true });
        writeFileSync(absolute, content);
      }
    }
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

  /** Absolute path for a repository-relative one, rejecting any escape, including through symlinks. */
  #resolve(file: string): string {
    const absolute = path.resolve(this.root, file);
    const inside = (candidate: string) => candidate.startsWith(this.root + path.sep);
    if (path.isAbsolute(file) || !inside(absolute)) throw new ChangeRejected(`Path is outside the repository: ${file}`);
    let existing = absolute;
    while (!existsSync(existing)) existing = path.dirname(existing);
    const real = realpathSync(existing);
    if (real !== this.root && !inside(real)) throw new ChangeRejected(`Path leaves the repository through a symlink: ${file}`);
    return absolute;
  }
}

function applyEdits(file: string, content: string, edits: { oldText: string; newText: string }[]): string {
  if (edits.length === 0) throw new ChangeRejected(`The edit of ${file} has no replacements`);
  return edits.reduce((text, { oldText, newText }) => {
    const first = oldText ? text.indexOf(oldText) : -1;
    if (first === -1) throw new ChangeRejected(`In ${file}, this oldText does not occur:\n${oldText}`);
    if (text.indexOf(oldText, first + 1) !== -1) {
      throw new ChangeRejected(`In ${file}, this oldText occurs more than once; include more of its surroundings:\n${oldText}`);
    }
    return text.slice(0, first) + newText + text.slice(first + oldText.length);
  }, content);
}
