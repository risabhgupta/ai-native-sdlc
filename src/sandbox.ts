import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { SandboxConfig } from "./config.ts";
import { isSecret } from "./protection.ts";
import type { TestResult } from "./types.ts";

const run = promisify(execFile);
const MAX_OUTPUT = 20_000;
// Credentials the project's own tests have no business reading, and a variable that would make
// a nested `node --test` report success whatever happens.
const WITHHELD_ENV = /^(ANTHROPIC_|JIRA_|GH_|GITHUB_TOKEN$|CLAUDE_CODE_OAUTH_TOKEN$|NODE_TEST_CONTEXT$)/;

/** Runs the project's test command, in a container if one is configured. */
export async function runCommand(
  root: string,
  command: string,
  timeoutSeconds: number,
  sandbox: SandboxConfig | undefined,
): Promise<TestResult> {
  if (!sandbox) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !WITHHELD_ENV.test(name)));
    // A separate process group, so a timeout also stops whatever the shell started.
    const child = spawn(command, { cwd: root, env, shell: true, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const { status, output } = await collect(child, timeoutSeconds, async () => {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    });
    return { status, command, output };
  }

  await ensureImage(sandbox.image);
  const name = `sdlc-${randomBytes(6).toString("hex")}`;
  // The project is streamed in as a copy and nothing is mounted, so the container can reach neither
  // this machine's files nor the repository itself, and whatever it writes disappears with it.
  const tar = spawn("tar", ["-c", "-f", "-", "--null", "-T", "-"], {
    cwd: root,
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const child = spawn("docker", containerArguments(name, command, sandbox), { stdio: ["pipe", "pipe", "pipe"] });
  let tarErrors = "";
  tar.stderr.on("data", (chunk: Buffer) => (tarErrors += chunk.toString("utf8")));
  const copied = new Promise<void>((resolve, reject) => {
    tar.on("error", reject);
    tar.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`Copying the project into the sandbox failed: ${tarErrors.slice(-500)}`))));
  });
  // Either side may stop first, when the container fails to start or is killed. The exit codes tell the story.
  tar.stdin.on("error", () => {});
  child.stdin.on("error", () => tar.kill());
  tar.stdout.pipe(child.stdin);
  tar.stdin.end(listProject(root, new Set(sandbox.exclude)).map((file) => `./${file}\0`).join(""));

  const result = collect(child, timeoutSeconds, async () => {
    await run("docker", ["kill", name]).catch(() => child.kill("SIGKILL"));
  });
  const [outcome, copy] = await Promise.allSettled([result, copied]);
  if (outcome.status === "rejected") throw outcome.reason;
  // Docker reserves these codes for its own failures, which no code change can fix.
  if (outcome.value.exitCode === 125) throw new Error(`Docker could not start the sandbox: ${outcome.value.output.slice(-1_000)}`);
  if (copy.status === "rejected") throw copy.reason;
  return { status: outcome.value.status, command, output: outcome.value.output };
}

export function containerArguments(name: string, command: string, sandbox: SandboxConfig): string[] {
  return [
    "run", "--rm", "--interactive", "--init",
    "--name", name,
    "--network", sandbox.network,
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--pids-limit", "1024",
    "--memory", sandbox.memory,
    "--cpus", String(sandbox.cpus),
    "--env", "CI=true",
    "--entrypoint", "sh",
    sandbox.image,
    "-c", 'mkdir -p /workspace && cd /workspace && tar -xof - && exec sh -c "$1"', "sh", command,
  ];
}

/** Every file the tests may need, including ignored ones such as dependencies, but no secrets, history or run state. */
export function listProject(root: string, exclude: Set<string>): string[] {
  const files: string[] = [];
  const visit = (directory: string, inDependencies: boolean) => {
    for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const file = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.name === ".git" || file === ".sdlc" || exclude.has(entry.name)) continue;
      // Published packages ship sample certificates that their code may load.
      if (!inDependencies && isSecret(file)) continue;
      if (entry.isDirectory()) visit(file, inDependencies || entry.name === "node_modules");
      else if (entry.isFile() || entry.isSymbolicLink()) files.push(file);
    }
  };
  visit("", false);
  return files;
}

// Outside the test timeout, which a first download could otherwise use up.
async function ensureImage(image: string): Promise<void> {
  try {
    await run("docker", ["image", "inspect", image]);
  } catch {
    try {
      await run("docker", ["pull", "--quiet", image], { timeout: 900_000 });
    } catch (error) {
      throw new Error(`The sandbox image ${image} is not available. Is Docker running? ${(error as { stderr?: string }).stderr ?? ""}`.trim());
    }
  }
}

function collect(
  child: ChildProcess,
  timeoutSeconds: number,
  kill: () => Promise<void>,
): Promise<Pick<TestResult, "status" | "output"> & { exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    let output = "";
    const append = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-MAX_OUTPUT);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void kill();
    }, timeoutSeconds * 1000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      if (timedOut) output += `\nTimed out after ${timeoutSeconds} seconds`;
      resolve({ status: exitCode === 0 && !timedOut ? "passed" : "failed", output, exitCode });
    });
  });
}
