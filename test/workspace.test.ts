import assert from "node:assert/strict";
import { existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Workspace } from "../src/workspace.ts";
import { createRepo, write } from "./helpers.ts";

test("writes outside the repository or to protected paths are refused, leaving nothing behind", async () => {
  const root = createRepo({ ".gitignore": "ignored.txt\n" });
  symlinkSync(tmpdir(), path.join(root, "link"));
  const workspace = await Workspace.open(root);
  const paths = [
    "../escape.txt", "/tmp/escape.txt", "link/escape.txt", "link", ".git/hooks/pre-commit", ".GIT/config", "a/../.git/config",
    ".sdlc/runs/x", ".github/workflows/ci.yml", "sdlc.config.json", ".env", ".env.local", "deploy.pem", "ignored.txt",
  ];
  for (const file of paths) {
    const changes = [...write("ok.txt", "x").changes, ...write(file, "x").changes];
    await assert.rejects(workspace.applyAndCommit({ summary: "x", changes }), /Refusing|outside|symlink/, file);
  }
  assert.equal(existsSync(path.join(root, "ok.txt")), false);
  assert.equal(await workspace.git("rev-list", "--count", "HEAD"), "1");
});

test("commits writes and deletes", async () => {
  const workspace = await Workspace.open(createRepo({ "old.txt": "x" }));
  await workspace.applyAndCommit({
    summary: "Swap",
    changes: [
      { path: "old.txt", action: "delete", content: "" },
      { path: "never-existed.txt", action: "delete", content: "" },
      { path: "src/new [1].txt", action: "write", content: "y" },
    ],
  });
  assert.deepEqual(await workspace.listFiles(), ["src/new [1].txt"]);
  await workspace.assertClean();
});

test("secret and binary files are never read", async () => {
  const workspace = await Workspace.open(createRepo({ ".env": "KEY=1", ".env.example": "KEY=", "data.bin": "a\0b" }));
  assert.equal(workspace.read(".env"), undefined);
  assert.equal(workspace.read("data.bin"), undefined);
  assert.equal(workspace.read(".env.example"), "KEY=");
  assert.deepEqual(await workspace.listFiles(), [".env.example", "data.bin"]);
});

test("the test command does not see credentials", async () => {
  const workspace = await Workspace.open(createRepo());
  process.env["JIRA_API_TOKEN"] = "hunter2";
  const result = await workspace.runTests("env", 10);
  delete process.env["JIRA_API_TOKEN"];
  assert.equal(result.status, "passed");
  assert.doesNotMatch(result.output, /hunter2/);
});

test("a test command that hangs is stopped along with its children", async () => {
  const workspace = await Workspace.open(createRepo());
  const result = await workspace.runTests("sleep 30 & sleep 30", 0.3);
  assert.equal(result.status, "failed");
  assert.match(result.output, /Timed out/);
});
