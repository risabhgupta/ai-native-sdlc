import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseConfig } from "../src/config.ts";
import { assertWatchable } from "../src/watch.ts";

test("the example configuration is valid and safe to watch with, and everything has a default", () => {
  assertWatchable(parseConfig(JSON.parse(readFileSync(new URL("../sdlc.config.example.json", import.meta.url), "utf8"))));
  const defaults = parseConfig({});
  assert.deepEqual([defaults.maxCostUsd, defaults.jira.createIssues, defaults.sandbox], [25, true, undefined]);
  assert.throws(() => parseConfig({ tetsCommand: "npm test" }), /tetsCommand/);
});
