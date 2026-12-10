import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type * as z from "zod";
import type { Config } from "./config.ts";

export interface GenerateRequest<T> {
  /** Short name for progress output and errors. */
  label: string;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
}

/** The only thing the stages need from a model, so tests can supply a fake. */
export interface Llm {
  generate<T>(request: GenerateRequest<T>): Promise<T>;
}

export class ClaudeLlm implements Llm {
  // Created on first use, so commands that never call the model need no credentials.
  #client: Anthropic | undefined;
  readonly #config: Pick<Config, "model" | "effort">;

  constructor(config: Pick<Config, "model" | "effort">, client?: Anthropic) {
    this.#config = config;
    this.#client = client;
  }

  async generate<T>({ label, system, prompt, schema }: GenerateRequest<T>): Promise<T> {
    this.#client ??= new Anthropic();
    // Only the schema is sent on: the helper's automatic parsing would throw a generic
    // parse error before we could report a refusal or a truncated response.
    const format = betaZodOutputFormat(schema);
    const message = await this.#client.beta.messages
      .stream({
        model: this.#config.model,
        max_tokens: 64_000,
        system,
        messages: [{ role: "user", content: prompt }],
        thinking: { type: "adaptive" },
        output_config: {
          effort: this.#config.effort,
          format: { type: format.type, schema: format.schema },
        },
        // If a safety classifier declines, retry on Anthropic's recommended model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      })
      .finalMessage();

    if (message.stop_reason === "refusal") {
      throw new Error(`${label}: the model declined (${message.stop_details?.category ?? "no category"})`);
    }
    if (message.stop_reason === "max_tokens") {
      throw new Error(`${label}: the response hit the output limit; split the work into smaller pieces`);
    }
    const text = message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`${label}: the model returned invalid JSON (stop reason: ${message.stop_reason})`);
    }
    return schema.parse(json);
  }
}
