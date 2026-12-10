import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/commands.js";

test("adds, lists and completes items", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "todo-")), "todo.json");
  assert.equal(run(file, ["add", "Buy", "milk"]), "Added 1");
  run(file, ["add", "Walk"]);
  assert.equal(run(file, ["list"]), "1. Buy milk\n2. Walk");
  assert.equal(run(file, ["done", "1"]), "Done: Buy milk");
  assert.equal(run(file, ["list"]), "2. Walk");
  assert.throws(() => run(file, ["done", "9"]), /No item 9/);
});
