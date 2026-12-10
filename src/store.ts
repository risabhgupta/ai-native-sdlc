import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { designMarkdown, planMarkdown, reviewMarkdown } from "./render.ts";
import { RunStateSchema, type RunState } from "./types.ts";

/** Run state and readable artifacts, under `.sdlc/` in the target repository. */
export class RunStore {
  readonly #base: string;
  readonly #runs: string;

  constructor(root: string) {
    this.#base = path.join(root, ".sdlc");
    this.#runs = path.join(this.#base, "runs");
  }

  create(brief: string, jiraKey?: string): RunState {
    const now = new Date();
    const state: RunState = {
      id: `${now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")}-${randomBytes(3).toString("hex")}`,
      createdAt: now.toISOString(),
      brief,
      stage: "plan",
      status: "ready",
      contextFiles: [],
      ...(jiraKey && { jira: { sourceKey: jiraKey, children: {}, deliveryCommented: false } }),
    };
    this.save(state);
    return state;
  }

  directory(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new Error(`Invalid run id: ${id}`);
    return path.join(this.#runs, id);
  }

  save(state: RunState): void {
    const directory = this.directory(state.id);
    mkdirSync(directory, { recursive: true });
    // Ignores itself too, so the target repository's own .gitignore stays untouched.
    writeFileSync(path.join(this.#base, ".gitignore"), "*\n");
    const file = path.join(directory, "state.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
    renameSync(`${file}.tmp`, file);
    if (state.plan) writeFileSync(path.join(directory, "plan.md"), planMarkdown(state.plan));
    if (state.design) writeFileSync(path.join(directory, "design.md"), designMarkdown(state.design));
    if (state.review) writeFileSync(path.join(directory, "review.md"), reviewMarkdown(state.review, state.test));
  }

  /** All run ids, oldest first (ids start with their creation time). */
  list(): string[] {
    return existsSync(this.#runs) ? readdirSync(this.#runs).sort() : [];
  }

  /** Loads a run, or the most recent one if no id is given. */
  load(id = this.list().at(-1)): RunState {
    if (!id) throw new Error("There are no runs yet: use `sdlc start`");
    const file = path.join(this.directory(id), "state.json");
    if (!existsSync(file)) throw new Error(`No such run: ${id}`);
    return RunStateSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  }
}
