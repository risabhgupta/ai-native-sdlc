import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import * as z from "zod";
import type { LlmTool } from "./llm.ts";

export const SERVER_NAME = "repository";
const MAX_CALLS = 120;
const MAX_BODY_BYTES = 1_000_000;

export interface ToolServer {
  /** What Claude Code needs to connect, in the format of --mcp-config. */
  config: object;
  close: () => Promise<void>;
}

const RequestSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

/**
 * Offers tools to one Claude Code session over the Model Context Protocol. They run in this process, so the
 * session itself needs no access to the repository. Only holders of the random token can connect.
 */
export async function serveTools(tools: LlmTool[]): Promise<ToolServer> {
  const authorization = `Bearer ${randomBytes(32).toString("hex")}`;
  let calls = 0;

  const call = async (name: unknown, input: unknown) => {
    if (++calls > MAX_CALLS) return failure("The tool limit is reached. Answer now with what you have.");
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) return failure(`No such tool: ${String(name)}`);
    try {
      return { content: [{ type: "text", text: await tool.run(tool.schema.parse(input ?? {})) }] };
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
  };
  const answer = (method: string, params: Record<string, unknown> = {}): object | Promise<object> | undefined => {
    switch (method) {
      case "initialize":
        return { protocolVersion: params["protocolVersion"], capabilities: { tools: {} }, serverInfo: { name: SERVER_NAME, version: "1" } };
      case "ping":
        return {};
      case "tools/list":
        return { tools: tools.map(({ name, description, schema }) => ({ name, description, inputSchema: z.toJSONSchema(schema) })) };
      case "tools/call":
        return call(params["name"], params["arguments"]);
      default:
        return undefined;
    }
  };

  const server = createServer(async (request, response) => {
    const send = (status: number, body?: object) =>
      response.writeHead(status, { "content-type": "application/json" }).end(body && JSON.stringify(body));
    try {
      if (request.headers.authorization !== authorization) return send(401);
      if (request.method !== "POST") return send(405);
      const { id, method, params } = RequestSchema.parse(JSON.parse(await readBody(request)));
      // A message without an id is a notification, which is not answered.
      if (id === undefined) return send(202);
      const result = await answer(method, params);
      return send(200, { jsonrpc: "2.0", id, ...(result ? { result } : { error: { code: -32601, message: `Unknown method: ${method}` } }) });
    } catch {
      return send(400);
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    config: { mcpServers: { [SERVER_NAME]: { type: "http", url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: authorization } } } },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

const failure = (text: string) => ({ isError: true, content: [{ type: "text", text }] });

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("Request too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
