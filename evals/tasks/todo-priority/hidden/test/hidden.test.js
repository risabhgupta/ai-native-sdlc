import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/commands.js";

const newFile = () => path.join(mkdtempSync(path.join(tmpdir(), "todo-")), "todo.json");

test("sorts by priority, keeping the order within one", () => {
  const file = newFile();
  run(file, ["add", "Read", "--priority", "low"]);
  run(file, ["add", "Walk"]);
  run(file, ["add", "Pay", "rent", "--priority", "high"]);
  run(file, ["add", "Cook"]);
  run(file, ["add", "--priority", "high", "Call", "mum"]);
  assert.equal(run(file, ["list"]), "3. Pay rent (high)\n5. Call mum (high)\n2. Walk\n4. Cook\n1. Read (low)");
  assert.equal(run(file, ["list", "--priority", "low"]), "1. Read (low)");
  assert.equal(run(file, ["list", "--priority", "normal"]), "2. Walk\n4. Cook");
});
test("refuses unknown priorities without adding", () => {
  const file = newFile();
  assert.throws(() => run(file, ["add", "X", "--priority", "urgent"]), { message: "Unknown priority: urgent" });
  assert.equal(run(file, ["list"]), "");
});
test("old lists keep working", () => {
  const file = newFile();
  writeFileSync(file, JSON.stringify([{ id: 1, text: "Old", done: false }, { id: 2, text: "Gone", done: true }]));
  run(file, ["add", "New", "--priority", "high"]);
  assert.equal(run(file, ["list"]), "3. New (high)\n1. Old");
  assert.equal(run(file, ["list", "--priority", "normal"]), "1. Old");
  run(file, ["done", "1"]);
  assert.equal(run(file, ["list"]), "3. New (high)");
});
