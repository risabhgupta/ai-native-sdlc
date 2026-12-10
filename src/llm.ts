import Anthropic, { type ClientOptions } from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import * as z from "zod";
import type { Config } from "./config.ts";
import type { TokenCounts } from "./usage.ts";

type Message = Anthropic.Beta.BetaMessage;

/** A read-only tool the model may call while it works on an answer. */
export interface LlmTool {
  name: string;
  description: string;
  schema: z.ZodType;
  run: (input: unknown) => Promise<string>;
}

export interface GenerateRequest<T> {
  /** Short name for progress output and errors. */
  label: string;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  tools?: LlmTool[];
}

/** The only thing the stages need from a model, so tests can supply a fake. */
export interface Llm {
  generate<T>(request: GenerateRequest<T>): Promise<T>;
}

export interface LlmHooks {
  /** Called before every request; throws to stop the run, for example over budget. */
  beforeRequest: () => void;
  /** `costUsd` is given where the cost is already known. */
  onUsage: (model: string, tokens: TokenCounts, costUsd?: number) => void;
}

const MAX_TOOL_ROUNDS = 40;

/** A client for the credentials in the environment. Keys that cover several workspaces also need to name one. */
export function createClient(options: ClientOptions = {}): Anthropic {
  const workspace = process.env["ANTHROPIC_WORKSPACE_ID"];
  return new Anthropic({ ...options, ...(workspace && { defaultHeaders: { "anthropic-workspace-id": workspace } }) });
}

export class ClaudeLlm implements Llm {
  // Created on first use, so commands that never call the model need no credentials.
  #client: Anthropic | undefined;
  readonly #config: Pick<Config, "model" | "effort">;
  readonly #hooks: LlmHooks;

  constructor(config: Pick<Config, "model" | "effort">, hooks: LlmHooks, client?: Anthropic) {
    this.#config = config;
    this.#hooks = hooks;
    this.#client = client;
  }

  async generate<T>({ label, system, prompt, schema, tools = [] }: GenerateRequest<T>): Promise<T> {
    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: prompt }];
    for (let round = 1; ; round++) {
      const message = await this.#request(system, messages, schema, tools, round > MAX_TOOL_ROUNDS);
      if (message.stop_reason === "refusal") {
        throw new Error(`${label}: the model declined (${message.stop_details?.category ?? "no category"})`);
      }
      if (message.stop_reason === "max_tokens") {
        throw new Error(`${label}: the response hit the output limit; split the work into smaller stories`);
      }
      if (message.stop_reason !== "tool_use") return parse(label, message, schema);

      // The history only ever grows, which keeps both the prompt cache and the model's reasoning valid.
      const content = replayable(message.content);
      const calls = content.filter((block) => block.type === "tool_use");
      const results = await Promise.all(calls.map((call) => runTool(tools, call)));
      messages.push({ role: "assistant", content: content as Anthropic.Beta.BetaContentBlockParam[] });
      messages.push({
        role: "user",
        content:
          round === MAX_TOOL_ROUNDS
            ? [...results, { type: "text", text: "The tool limit is reached. Answer now with what you have." }]
            : results,
      });
    }
  }

  async #request(
    system: string,
    messages: Anthropic.Beta.BetaMessageParam[],
    schema: z.ZodType,
    tools: LlmTool[],
    toolsExhausted: boolean,
  ): Promise<Message> {
    this.#hooks.beforeRequest();
    this.#client ??= createClient();
    // Only the schema is sent on: the helper's automatic parsing would throw a generic
    // parse error before we could report a refusal or a truncated response.
    const format = betaZodOutputFormat(schema);
    const message = await this.#client.beta.messages
      .stream({
        model: this.#config.model,
        max_tokens: 64_000,
        system,
        messages,
        thinking: { type: "adaptive" },
        output_config: { effort: this.#config.effort, format: { type: format.type, schema: format.schema } },
        ...(tools.length > 0 && {
          tools: tools.map(({ name, description, schema: input }) => ({
            name,
            description,
            input_schema: z.toJSONSchema(input) as Anthropic.Beta.BetaTool.InputSchema,
          })),
          tool_choice: { type: toolsExhausted ? ("none" as const) : ("auto" as const) },
          // Every round resends the conversation so far. Without tools there is no second request to benefit.
          cache_control: { type: "ephemeral" as const },
        }),
        // If a safety classifier declines, retry on Anthropic's recommended model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      })
      .finalMessage();
    this.#reportUsage(message);
    return message;
  }

  #reportUsage({ model, usage }: Message): void {
    // With a fallback, the top-level numbers cover only the last attempt; iterations cover all of them.
    const attempts = (usage.iterations ?? []).filter(({ type }) => type === "message" || type === "fallback_message");
    for (const attempt of attempts.length > 0 ? attempts : [usage]) {
      this.#hooks.onUsage(("model" in attempt && attempt.model) || model, {
        inputTokens: attempt.input_tokens,
        cacheReadTokens: attempt.cache_read_input_tokens ?? 0,
        cacheWriteTokens: attempt.cache_creation_input_tokens ?? 0,
        outputTokens: attempt.output_tokens,
      });
    }
  }
}

/** Drops what a declined attempt left behind and the API does not accept back: its reasoning and tool calls. */
function replayable(content: Message["content"]): Message["content"] {
  const boundary = content.findLastIndex(({ type }) => type === "fallback");
  return content.filter((block, index) => index >= boundary || block.type === "text");
}

async function runTool(
  tools: LlmTool[],
  { id, name, input }: Anthropic.Beta.BetaToolUseBlock,
): Promise<Anthropic.Beta.BetaToolResultBlockParam> {
  try {
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`No such tool: ${name}`);
    return { type: "tool_result", tool_use_id: id, content: await tool.run(tool.schema.parse(input)) };
  } catch (error) {
    return { type: "tool_result", tool_use_id: id, is_error: true, content: error instanceof Error ? error.message : String(error) };
  }
}

function parse<T>(label: string, message: Message, schema: z.ZodType<T>): T {
  const text = message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
  // Text before the answer is possible in a conversation with tools, where the last block is the answer.
  const last = message.content.findLast((block) => block.type === "text")?.text ?? "";
  for (const candidate of [text, last]) {
    try {
      return schema.parse(JSON.parse(candidate));
    } catch (error) {
      if (error instanceof z.ZodError) throw new Error(`${label}: unexpected response\n${z.prettifyError(error)}`);
    }
  }
  throw new Error(`${label}: the model returned invalid JSON (stop reason: ${message.stop_reason})`);
}
