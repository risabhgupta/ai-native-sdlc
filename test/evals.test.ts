import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { evaluate } from "../evals/run.ts";
import { applySolution, grade, loadTasks, setUp, TEST_COMMAND } from "../evals/tasks.ts";
import { parseConfig } from "../src/config.ts";
import { runCommand } from "../src/sandbox.ts";
import { approved, smallPlan, write } from "./helpers.ts";

for (const task of loadTasks()) {
  test(`eval ${task.name}: the hidden checks fail before and pass with the reference solution`, async () => {
    const before = setUp(task);
    assert.equal((await runCommand(before, TEST_COMMAND, 60, undefined)).status, "passed", "the project starts out healthy");
    assert.equal((await grade(task, before, undefined)).status, "failed");
    const after = setUp(task);
    applySolution(task, after);
    const own = await runCommand(after, TEST_COMMAND, 60, undefined);
    assert.equal(own.status, "passed", own.output);
    const hidden = await grade(task, after, undefined);
    assert.equal(hidden.status, "passed", hidden.output);
  });
}

test("an eval measures the hidden checks, not what the workflow believes", async () => {
  const [task] = loadTasks(["fix-slugify"]);
  assert.ok(task);
  const solution = readFileSync(path.join(task.directory, "solution/src/slugify.js"), "utf8");
  const lazy = 'export const slugify = (title) => title === "!!!" ? "untitled" : title.toLowerCase().replace(/[^a-z0-9]+/g, "-");\n';
  const acceptance = {
    files: [{ story: 1, path: "test/acceptance.test.js", content: 'import { slugify } from "../src/slugify.js";\nif (slugify("!!!") !== "untitled") throw new Error("wrong");\n' }],
  };
  for (const [code, solved] of [[lazy, false], [solution, true]] as const) {
    const change = { summary: "Fix", changes: [{ ...write("src/slugify.js", code).changes[0]!, action: "write" as const }] };
    const responses: unknown[] = [smallPlan, acceptance, change, approved];
    const llm = {
      async generate({ schema, tools, label }: any) {
        if (label === "Implementing") await tools.find(({ name }: any) => name === "read_file").run({ path: "src/slugify.js" });
        return schema.parse(responses.shift());
      },
    };
    const result = await evaluate(task, parseConfig({ testCommand: TEST_COMMAND }), () => llm, () => {});
    assert.deepEqual([result.finished, result.solved], [true, solved], result.problem);
  }
});
