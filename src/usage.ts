import type { RunState, Usage } from "./types.ts";

export type TokenCounts = Pick<Usage, "inputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "outputTokens">;

interface Price {
  input: number;
  cacheRead: number;
  output: number;
}

// US dollars per million tokens on the Claude API: https://platform.claude.com/docs/en/about-claude/pricing
const PRICES: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, cacheRead: 0.2, output: 40 },
  "claude-opus-5-5": { input: 4, cacheRead: 0.2, output: 20 },
  "claude-opus-5": { input: 5, cacheRead: 0.5, output: 25 },
  "claude-opus-4-8": { input: 5, cacheRead: 0.5, output: 25 },
  "claude-sonnet-5-5": { input: 2, cacheRead: 0.1, output: 10 },
  "claude-sonnet-5": { input: 2, cacheRead: 0.2, output: 10 },
};
const CACHE_WRITE_PREMIUM = 1.25;

export function costOf(model: string, tokens: TokenCounts): number | null {
  const price = PRICES[model];
  if (!price) return null;
  return (
    (tokens.inputTokens * price.input +
      tokens.cacheWriteTokens * price.input * CACHE_WRITE_PREMIUM +
      tokens.cacheReadTokens * price.cacheRead +
      tokens.outputTokens * price.output) /
    1_000_000
  );
}

/** Adds one request to the run's totals, kept per stage and model. */
export function recordUsage(state: RunState, model: string, tokens: TokenCounts): void {
  const cost = costOf(model, tokens);
  const entry = state.usage.find((usage) => usage.stage === state.stage && usage.model === model);
  if (!entry) {
    state.usage.push({ stage: state.stage, model, requests: 1, ...tokens, costUsd: cost });
    return;
  }
  entry.requests += 1;
  entry.inputTokens += tokens.inputTokens;
  entry.cacheReadTokens += tokens.cacheReadTokens;
  entry.cacheWriteTokens += tokens.cacheWriteTokens;
  entry.outputTokens += tokens.outputTokens;
  entry.costUsd = cost === null || entry.costUsd === null ? null : entry.costUsd + cost;
}

export function totalCost(state: RunState): { usd: number; complete: boolean } {
  return {
    usd: state.usage.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0),
    complete: state.usage.every(({ costUsd }) => costUsd !== null),
  };
}

export function assertWithinBudget(state: RunState, maxCostUsd: number): void {
  const { usd } = totalCost(state);
  if (usd >= maxCostUsd) {
    throw new Error(`The run has cost $${usd.toFixed(2)}, reaching maxCostUsd (${maxCostUsd}); raise it and run \`sdlc resume\` to continue`);
  }
}
