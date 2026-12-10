import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parseConfig } from "../src/config.ts";
import { listProject, runCommand } from "../src/sandbox.ts";
import { createRepo } from "./helpers.ts";

const IMAGE = "node:24-alpine";
const { sandbox } = parseConfig({ sandbox: { image: IMAGE, memory: "512m", cpus: 1 } });
const hasDocker = (() => {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
// GitHub Actions must not skip these quietly.
const docker = { skip: !hasDocker && !process.env["GITHUB_ACTIONS"] && "Docker is not running" };

function project() {
  const root = createRepo({ "a.txt": "hello", ".env": "KEY=hunter2", "server.pem": "hunter2" });
  mkdirSync(path.join(root, "node_modules/dep"), { recursive: true });
  writeFileSync(path.join(root, "node_modules/dep/sample.pem"), "sample");
  mkdirSync(path.join(root, ".sdlc/runs"), { recursive: true });
  writeFileSync(path.join(root, ".sdlc/runs/state.json"), "{}");
  symlinkSync("a.txt", path.join(root, "link"));
  writeFileSync(path.join(root, "-odd name.txt"), "");
  return root;
}

test("only project files go into the sandbox", () => {
  assert.deepEqual(listProject(project(), new Set()).sort(), ["-odd name.txt", "a.txt", "link", "node_modules/dep/sample.pem"]);
  assert.deepEqual(listProject(project(), new Set(["node_modules"])).sort(), ["-odd name.txt", "a.txt", "link"]);
});

test("without a sandbox, the command does not see credentials", async () => {
  process.env["JIRA_API_TOKEN"] = "hunter2";
  const result = await runCommand(createRepo(), "env", 10, undefined);
  delete process.env["JIRA_API_TOKEN"];
  assert.equal(result.status, "passed");
  assert.doesNotMatch(result.output, /hunter2/);
});

test("a command that hangs is stopped along with its children", async () => {
  const result = await runCommand(createRepo(), "sleep 30 & sleep 30", 0.3, undefined);
  assert.equal(result.status, "failed");
  assert.match(result.output, /Timed out/);
});

test("sandbox: runs the command on a copy of the project and reports its result", docker, async () => {
  const root = project();
  const passed = await runCommand(root, 'cat link && ls -a && node -p "40+2" && echo changed > a.txt && touch created', 60, sandbox);
  assert.equal(passed.status, "passed", passed.output);
  assert.match(passed.output, /hello/);
  assert.match(passed.output, /42/);
  assert.doesNotMatch(passed.output, /\.env|server\.pem|\.sdlc|\.git\b/);
  assert.equal(existsSync(path.join(root, "created")), false, "nothing is written back");
  const failed = await runCommand(root, "echo broken; exit 3", 60, sandbox);
  assert.deepEqual([failed.status, failed.output.trim()], ["failed", "broken"]);
});

test("sandbox: no credentials, network, host files or privileges", docker, async () => {
  process.env["ANTHROPIC_API_KEY"] = "hunter2";
  const root = project();
  const { output } = await runCommand(
    root,
    `env; grep -r hunter2 /workspace; ls ${root} /Users /var/run/docker.sock 2>&1; wget -T 3 -q -O- http://1.1.1.1 2>&1 && echo ONLINE; grep CapEff /proc/self/status; mount -t tmpfs x /mnt 2>&1 && echo PRIVILEGED; true`,
    60,
    sandbox,
  );
  delete process.env["ANTHROPIC_API_KEY"];
  assert.doesNotMatch(output, /hunter2|ONLINE|PRIVILEGED/);
  assert.equal(output.match(/No such file or directory/g)?.length, 3, output);
  assert.match(output, /CapEff:\s+0{16}/);
});

test("sandbox: a hanging command is stopped and its container removed", docker, async () => {
  const result = await runCommand(createRepo(), "echo started; sleep 60", 5, sandbox);
  assert.equal(result.status, "failed");
  assert.match(result.output, /Timed out/);
  const left = execFileSync("docker", ["ps", "-a", "--filter", "name=^sdlc-", "--format", "{{.Names}}"], { encoding: "utf8" });
  assert.equal(left.trim(), "");
});

test("sandbox: a missing image is an error, not a test failure", docker, async () => {
  const missing = { ...sandbox!, image: "localhost:1/no-such-image" };
  await assert.rejects(runCommand(createRepo(), "true", 10, missing), /is not available/);
});
