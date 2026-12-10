import assert from "node:assert/strict";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import * as z from "zod";
import { adfToText, JiraClient, jiraCredentialsFromEnv, textToAdf } from "../src/jira.ts";
import { ClaudeLlm } from "../src/llm.ts";

interface Call {
  url: string;
  method: string;
  body: any;
  headers: Headers;
}

function fakeFetch(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
    const call = {
      url: String(url),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      headers: new Headers(init?.headers),
    };
    calls.push(call);
    return respond(call);
  };
  return { calls, fetchImpl: fetchImpl as typeof fetch };
}

const credentials = { baseUrl: "https://demo.atlassian.net/", email: "a@example.com", apiToken: "token" };

test("Jira: creates a child issue with the project's own issue type", async () => {
  const { calls, fetchImpl } = fakeFetch(({ method }) =>
    method === "POST"
      ? Response.json({ id: "1", key: "DEMO-2" }, { status: 201 })
      : Response.json({
          issueTypes: [
            { id: "1", name: "Epic", subtask: false, hierarchyLevel: 1 },
            { id: "2", name: "Task", subtask: false, hierarchyLevel: 0 },
            { id: "3", name: "Story", subtask: false, hierarchyLevel: 0 },
          ],
        }),
  );
  const jira = new JiraClient(credentials, fetchImpl);
  const issue = { projectKey: "DEMO", level: "standard", summary: "Two\nlines", description: "Text", parentKey: "DEMO-1" } as const;
  assert.equal(await jira.createIssue(issue), "DEMO-2");
  assert.equal(calls[1]?.url, "https://demo.atlassian.net/rest/api/3/issue");
  assert.equal(calls[1]?.headers.get("authorization"), `Basic ${btoa("a@example.com:token")}`);
  const { fields } = calls[1]?.body;
  assert.deepEqual([fields.issuetype, fields.parent, fields.summary], [{ id: "3" }, { key: "DEMO-1" }, "Two lines"]);
  await assert.rejects(jira.createIssue({ ...issue, level: "subtask" }), /no subtask issue type/);
});

test("Jira: transitions by transition or status name, and reports a missing one", async () => {
  const { calls, fetchImpl } = fakeFetch(({ method }) =>
    method === "POST"
      ? new Response(null, { status: 204 })
      : Response.json({ transitions: [{ id: "31", name: "Start work", to: { name: "In Progress" } }] }),
  );
  const jira = new JiraClient(credentials, fetchImpl);
  assert.equal(await jira.transition("DEMO-1", "in progress"), true);
  assert.deepEqual(calls[1]?.body, { transition: { id: "31" } });
  assert.equal(await jira.transition("DEMO-1", "Done"), false);
});

test("Jira: errors carry the status but not the credentials", async () => {
  const { fetchImpl } = fakeFetch(() => new Response("No permission", { status: 403 }));
  await assert.rejects(new JiraClient(credentials, fetchImpl).getIssue("DEMO-1"), (error: Error) => {
    assert.match(error.message, /403: No permission/);
    assert.doesNotMatch(error.message, /token/);
    return true;
  });
  assert.throws(() => jiraCredentialsFromEnv({}), /JIRA_BASE_URL/);
  const http = { JIRA_BASE_URL: "http://jira.example", JIRA_EMAIL: "a", JIRA_API_TOKEN: "b" };
  assert.throws(() => jiraCredentialsFromEnv(http), /https/);
});

test("Atlassian documents convert both ways", () => {
  const text = "Intro\n- one\n- two\nOutro";
  assert.equal(adfToText(textToAdf(text)), text);
  assert.deepEqual(textToAdf(text).content?.map(({ type }) => type), ["paragraph", "bulletList", "paragraph"]);
  assert.equal(adfToText(null), "");
});

function claude(stopReason: string, text: string) {
  const events = [
    { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ];
  const body = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  const { calls, fetchImpl } = fakeFetch(() => new Response(body, { headers: { "content-type": "text/event-stream" } }));
  const client = new Anthropic({ apiKey: "test", fetch: fetchImpl, maxRetries: 0 });
  const llm = new ClaudeLlm({ model: "claude-opus-5-5", effort: "high" }, client);
  return { calls, ask: () => llm.generate({ label: "Planning", system: "s", prompt: "p", schema: z.object({ ok: z.boolean() }) }) };
}

test("Claude: requests a schema and returns validated output", async () => {
  const { calls, ask } = claude("end_turn", '{"ok":true}');
  assert.deepEqual(await ask(), { ok: true });
  const { body } = calls[0]!;
  assert.equal(body.model, "claude-opus-5-5");
  assert.equal(body.output_config.effort, "high");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.deepEqual(body.output_config.format.schema.required, ["ok"]);
});

test("Claude: refusals, truncation and malformed output are distinct errors", async () => {
  await assert.rejects(claude("refusal", "").ask(), /Planning: the model declined/);
  await assert.rejects(claude("max_tokens", '{"ok":').ask(), /output limit/);
  await assert.rejects(claude("end_turn", "nope").ask(), /invalid JSON/);
  await assert.rejects(claude("end_turn", '{"ok":1}').ask());
});
