import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Explorer } from "../src/explore.ts";
import { ChangeRejected, Workspace } from "../src/workspace.ts";
import { createRepo, write } from "./helpers.ts";

const edit = (file: string, oldText: string, newText: string) => ({
  summary: "Edit",
  changes: [{ path: file, action: "edit" as const, content: "", edits: [{ oldText, newText }] }],
});

test("writes outside the repository or to protected paths are refused, leaving nothing behind", async () => {
  const root = createRepo({ ".gitignore": "ignored.txt\n" });
  symlinkSync(tmpdir(), path.join(root, "link"));
  const workspace = await Workspace.open(root);
  const paths = [
    "../escape.txt", "/tmp/escape.txt", "link/escape.txt", "link", ".git/hooks/pre-commit", ".GIT/config", "a/../.git/config",
    ".sdlc/runs/x", ".github/workflows/ci.yml", ".github/copilot-instructions.md", "sdlc.config.json", ".env", ".env.local",
    "deploy.pem", ".npmrc", "ignored.txt", "CLAUDE.md", "packages/a/AGENTS.md", ".claude/settings.json", ".cursorrules",
    ".cursor/rules/x.mdc", ".mcp.json", ".husky/pre-commit", ".vscode/tasks.json", ".gitmodules", ".pre-commit-config.yaml", "./ok2.txt",
  ];
  for (const file of paths) {
    const changes = [...write("ok.txt", "x").changes, ...write(file, "x").changes];
    await assert.rejects(workspace.applyAndCommit({ summary: "x", changes }), ChangeRejected, file);
  }
  assert.equal(existsSync(path.join(root, "ok.txt")), false);
  assert.equal(await workspace.git("rev-list", "--count", "HEAD"), "1");
  await workspace.applyAndCommit(write("docs/agents-guide.md", "fine"));
});

test("commits writes, edits and deletes", async () => {
  const workspace = await Workspace.open(createRepo({ "old.txt": "x", "code.txt": "one two two" }));
  await workspace.applyAndCommit({
    summary: "Swap",
    changes: [
      { path: "old.txt", action: "delete", content: "", edits: [] },
      { path: "never-existed.txt", action: "delete", content: "", edits: [] },
      { path: "src/new [1].txt", action: "write", content: "y", edits: [] },
      { path: "code.txt", action: "edit", content: "", edits: [{ oldText: "one", newText: "$& 1" }, { oldText: "$& 1 two", newText: "three" }] },
    ],
  });
  assert.deepEqual(await workspace.listFiles(), ["code.txt", "src/new [1].txt"]);
  assert.equal(workspace.read("code.txt"), "three two", "replacement text is taken literally");
  await workspace.assertClean();
});

test("an edit must match exactly once", async () => {
  const workspace = await Workspace.open(createRepo({ "code.txt": "two two" }));
  await assert.rejects(workspace.applyAndCommit(edit("code.txt", "three", "x")), /does not occur/);
  await assert.rejects(workspace.applyAndCommit(edit("code.txt", "two", "x")), /more than once/);
  await assert.rejects(workspace.applyAndCommit(edit("code.txt", "", "x")), /does not occur/);
  await assert.rejects(workspace.applyAndCommit(edit("missing.txt", "a", "x")), /does not exist/);
});

test("git hooks in the repository are not run", async () => {
  const root = createRepo({ "a.txt": "x" });
  mkdirSync(path.join(root, ".git/hooks"), { recursive: true });
  writeFileSync(path.join(root, ".git/hooks/pre-commit"), "#!/bin/sh\ntouch hook-ran\nexit 1\n");
  chmodSync(path.join(root, ".git/hooks/pre-commit"), 0o755);
  await (await Workspace.open(root)).applyAndCommit(write("b.txt", "y"));
  assert.equal(existsSync(path.join(root, "hook-ran")), false);
});

test("temporary files are restored even when the action fails", async () => {
  const workspace = await Workspace.open(createRepo({ "a.txt": "original" }));
  const files = new Map([["a.txt", null], ["b/new.txt", "temporary"]]);
  await assert.rejects(workspace.withFiles(files, async () => {
    assert.equal(workspace.exists("a.txt"), false);
    assert.equal(workspace.read("b/new.txt"), "temporary");
    throw new Error("stop");
  }), /stop/);
  assert.equal(workspace.read("a.txt"), "original");
  assert.equal(workspace.exists("b/new.txt"), false);
});

test("exploring finds code but never secrets, untracked or hidden files", async () => {
  const root = createRepo({
    ".env": "KEY=needle", ".env.example": "KEY=", "data.bin": "needle\0b", "a.txt": "one\nneedle: 1\nthree", "hidden.txt": "needle",
  });
  writeFileSync(path.join(root, "untracked.txt"), "needle");
  const explorer = new Explorer(await Workspace.open(root), { hidden: ["hidden.txt"] });
  const call = (name: string, input: unknown) => explorer.tools.find((tool) => tool.name === name)!.run(input);
  assert.equal(await call("list_files", {}), ".env.example\na.txt\ndata.bin");
  assert.equal(await call("search", { pattern: "need(le|ful)" }), "a.txt:2:needle: 1");
  assert.equal(await call("search", { pattern: "absent" }), "No matches");
  assert.equal(await call("search", { pattern: "-x" }), "No matches", "a pattern is never taken for an option");
  await assert.rejects(call("search", { pattern: "(" }), /Search failed/);
  assert.equal(await call("read_file", { path: "a.txt", startLine: 2, endLine: 2 }), "needle: 1");
  assert.equal(explorer.seen.has("a.txt"), false, "a partial read does not count as having seen the file");
  await call("read_file", { path: "a.txt" });
  assert.equal(explorer.seen.has("a.txt"), true);
  for (const file of [".env", "hidden.txt", "untracked.txt", "data.bin", "../x", "/etc/passwd"]) {
    await assert.rejects(call("read_file", { path: file }), /No such file|too large/, file);
  }
});
