import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as z from "zod";
import { ClaudeCodeLlm } from "../src/claude-code.ts";
import type { LlmTool } from "../src/llm.ts";
import { serveTools } from "../src/tool-server.ts";
import { windowSettings } from "../src/window.ts";

const tool: LlmTool = {
  name: "double",
  description: "Doubles a number",
  schema: z.object({ n: z.number() }),
  run: async (input) => String((input as { n: number }).n * 2),
};
const usage = { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4, costUSD: 0.5 };

/** A stand-in for the `claude` command that runs the given code and prints what `reply` becomes. */
function fakeClaude(code: string) {
  const directory = mkdtempSync(path.join(tmpdir(), "fake-claude-"));
  const file = path.join(directory, "claude.mjs");
  writeFileSync(file, `#!${process.execPath}
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const prompt = readFileSync(0, "utf8");
const mcp = JSON.parse(readFileSync(option("--mcp-config"), "utf8")).mcpServers.repository;
const rpc = async (method, params, headers = mcp.headers) =>
  (await fetch(mcp.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
let reply;
${code}
writeFileSync(${JSON.stringify(path.join(directory, "seen.json"))}, JSON.stringify({ args, env: process.env, prompt, files: readdirSync("."), system: readFileSync(option("--system-prompt-file"), "utf8") }));
console.log(JSON.stringify({ is_error: false, modelUsage: { "claude-opus-5-5": ${JSON.stringify(usage)} }, ...reply }));
`);
  chmodSync(file, 0o755);
  const used: unknown[] = [];
  const hooks = { beforeRequest: () => {}, onUsage: (...details: unknown[]) => void used.push(details) };
  const llm = new ClaudeCodeLlm({ model: "claude-opus-5-5", effort: "high" }, hooks, file);
  return {
    used,
    hooks,
    seen: () => JSON.parse(readFileSync(path.join(directory, "seen.json"), "utf8")),
    ask: () => llm.generate({ label: "Planning", system: "Be brief", prompt: "p".repeat(300_000), schema: z.object({ ok: z.string() }), tools: [tool] }),
  };
}

test("a step runs in a Claude Code session that has only the tools it is given", async () => {
  const claude = fakeClaude(`
const { result } = await rpc("tools/call", { name: "double", arguments: { n: 21 } });
reply = { structured_output: { ok: result.content[0].text } };`);
  process.env["ANTHROPIC_API_KEY"] = "bad-key";
  process.env["JIRA_API_TOKEN"] = "hunter2";
  try {
    assert.deepEqual(await claude.ask(), { ok: "42" });
  } finally {
    delete process.env["ANTHROPIC_API_KEY"];
    delete process.env["JIRA_API_TOKEN"];
  }
  const { args, env, prompt, files, system } = claude.seen();
  assert.equal(prompt.length, 300_000);
  assert.equal(system, "Be brief");
  assert.deepEqual(files, [], "it starts in an empty folder");
  assert.equal(env.ANTHROPIC_API_KEY, undefined, "a key would be used instead of the login");
  assert.equal(env.JIRA_API_TOKEN, undefined);
  assert.equal(args[args.indexOf("--tools") + 1], "");
  for (const flag of ["--restricted", "--strict-mcp-config", "--no-session-persistence"]) assert.ok(args.includes(flag), flag);
  const schema = JSON.parse(args[args.indexOf("--json-schema") + 1]);
  assert.deepEqual([schema.required, schema.additionalProperties], [["ok"], false]);
  assert.equal(existsSync(args[args.indexOf("--mcp-config") + 1]), false, "nothing is left behind");
  assert.deepEqual(claude.used, [["claude-opus-5-5", { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }, 0.5]]);
});

test("a session without a usable answer is an error that says why", async () => {
  const limited = fakeClaude(`reply = { is_error: true, result: "You've hit your limit" }; process.exitCode = 1;`);
  await assert.rejects(limited.ask(), /Planning: the Claude Code session gave no answer. You've hit your limit/);
  assert.equal(limited.used.length, 1, "what it used still counts");
  await assert.rejects(fakeClaude(`reply = { result: "I would rather not" };`).ask(), /gave no answer. I would rather not/);
  await assert.rejects(fakeClaude(`reply = { structured_output: { ok: 1 } };`).ask(), /unexpected response/);
  await assert.rejects(fakeClaude(`console.error("Not a valid option"); process.exit(2);`).ask(), /ended unexpectedly \(exit code 2\). Not a valid option/);
  const missing = new ClaudeCodeLlm({ model: "m", effort: "low" }, limited.hooks, "/no/such/claude");
  await assert.rejects(missing.generate({ label: "x", system: "", prompt: "", schema: z.object({}) }), /not installed/);
});

test("the tool server answers only whoever has its token", async () => {
  const server = await serveTools([tool]);
  const { url, headers } = (server.config as any).mcpServers.repository;
  const post = (body: unknown, init: RequestInit = { headers }) => fetch(url, { method: "POST", body: JSON.stringify(body), ...init });
  try {
    assert.match(url, /^http:\/\/127\.0\.0\.1:/);
    assert.equal((await post({ id: 1, method: "tools/list" }, {})).status, 401);
    assert.equal((await fetch(url, { headers })).status, 405);
    assert.equal((await post({ method: "notifications/initialized" })).status, 202);
    assert.equal((await post("nonsense")).status, 400);
    const call = async (method: string, params?: object) => (await post({ id: 1, method, params })).json() as any;
    assert.equal((await call("initialize", { protocolVersion: "2025-11-25" })).result.protocolVersion, "2025-11-25");
    assert.equal((await call("tools/list")).result.tools[0].inputSchema.properties.n.type, "number");
    assert.equal((await call("unknown")).error.code, -32601);
    assert.equal((await call("tools/call", { name: "double", arguments: { n: "x" } })).result.isError, true);
    assert.equal((await call("tools/call", { name: "other" })).result.isError, true);
    for (let i = 0; i < 118; i++) await call("tools/call", { name: "double", arguments: { n: 1 } });
    assert.match((await call("tools/call", { name: "double", arguments: { n: 1 } })).result.content[0].text, /limit is reached/);
  } finally {
    await server.close();
  }
});

test("in the window, every decision asks the person", () => {
  const { permissions } = windowSettings("/tmp/x/sdlc") as any;
  for (const command of ["approve", "reject", "resume", "followup"]) {
    assert.ok(permissions.ask.includes(`Bash(/tmp/x/sdlc ${command} *)`));
    assert.ok(!permissions.allow.some((rule: string) => rule.includes(command)));
  }
  assert.ok(permissions.ask.includes("Bash(/tmp/x/sdlc learn * --accept *)"));
  const guide = readFileSync(new URL("../window/guide.md", import.meta.url), "utf8");
  assert.match(guide, /\{\{sdlc\}\} approve/);
});
