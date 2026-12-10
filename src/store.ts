import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { artifacts } from "./render.ts";
import { RunStateSchema, type RunState } from "./types.ts";

export interface NewRun {
  brief: string;
  baseBranch: string;
  mode?: RunState["mode"];
  jiraKey?: string | undefined;
}

/** Run state and readable artifacts, under `.sdlc/` in the target repository. */
export class RunStore {
  readonly #base: string;
  readonly #runs: string;

  constructor(root: string) {
    this.#base = path.join(root, ".sdlc");
    this.#runs = path.join(this.#base, "runs");
  }

  create({ brief, baseBranch, mode = "auto", jiraKey }: NewRun): RunState {
    const now = new Date();
    const state: RunState = {
      id: `${now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")}-${randomBytes(3).toString("hex")}`,
      createdAt: now.toISOString(),
      brief,
      mode,
      baseBranch,
      stage: "plan",
      status: "ready",
      usage: [],
      events: [],
      contextFiles: [],
      progress: { story: 0, coded: false },
      changedTests: [],
      followUps: { count: 0, commentIds: [], failedShas: [] },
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
    this.#prepare();
    const directory = this.directory(state.id);
    mkdirSync(directory, { recursive: true });
    const file = path.join(directory, "state.json");
    writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
    renameSync(`${file}.tmp`, file);
    for (const { name, content } of artifacts(state)) writeFileSync(path.join(directory, name), content);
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
    const result = RunStateSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!result.success) throw new Error(`Run ${id} was made by a different version of sdlc, or its state.json is damaged`);
    return result.data;
  }

  /** Runs `action` while no other sdlc process works in this repository, since they would share its working tree. */
  async exclusively<T>(action: () => Promise<T>): Promise<T> {
    this.#prepare();
    const lock = path.join(this.#base, "lock");
    const take = () => writeFileSync(lock, String(process.pid), { flag: "wx" });
    try {
      take();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const holder = Number(readFileSync(lock, "utf8"));
      if (isRunning(holder)) throw new Error(`Another sdlc process (${holder}) is working in this repository`);
      rmSync(lock, { force: true });
      take();
    }
    try {
      return await action();
    } finally {
      rmSync(lock, { force: true });
    }
  }

  #prepare(): void {
    mkdirSync(this.#base, { recursive: true });
    // Ignores itself too, so the target repository's own .gitignore stays untouched.
    writeFileSync(path.join(this.#base, ".gitignore"), "*\n");
  }
}

function isRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
