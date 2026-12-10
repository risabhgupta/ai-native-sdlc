import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ClaudeCodeLlm } from "../src/claude-code.ts";
import { parseConfig, type Config } from "../src/config.ts";
import type { Context } from "../src/context.ts";
import { advance, approve } from "../src/engine.ts";
import { ClaudeLlm, type Llm } from "../src/llm.ts";
import { costLine } from "../src/render.ts";
import { SKILLS, Skills } from "../src/skills.ts";
import { RunStore } from "../src/store.ts";
import type { RunState } from "../src/types.ts";
import { assertWithinBudget, recordUsage, totalCost } from "../src/usage.ts";
import { Workspace } from "../src/workspace.ts";
import { grade, loadTasks, setUp, TEST_COMMAND, type Task } from "./tasks.ts";

export interface EvalResult {
  task: string;
  skills: boolean;
  /** Whether the hidden checks pass: the only measure of success. */
  solved: boolean;
  /** Whether the workflow itself believed it was done. Claiming success without solving is the worst outcome. */
  finished: boolean;
  costUsd: number;
  minutes: number;
  requests: number;
  testRevisions: number;
  unconfirmedTests: number;
  problem: string;
  directory: string;
}

/** Takes one task through the real workflow, approving at every gate, without Jira or GitHub. */
export async function evaluate(
  task: Task,
  config: Config,
  llmFor: (state: RunState, save: () => void) => Llm,
  log: (message: string) => void,
): Promise<EvalResult> {
  const root = setUp(task);
  const store = new RunStore(root);
  const state = store.create({ brief: task.brief, baseBranch: "main" });
  const save = () => store.save(state);
  const unavailable = (): never => {
    throw new Error("Not available in an eval");
  };
  const context: Context = {
    state,
    config,
    workspace: await Workspace.open(root),
    llm: llmFor(state, save),
    jira: unavailable,
    codeHost: { publish: unavailable, push: unavailable, inspect: unavailable },
    save,
    log,
    skills: new Skills(root, config.disabledSkills),
  };
  const started = performance.now();
  let problem = "";
  try {
    await advance(context);
    while (state.stage !== "review") await approve(context);
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  }
  const minutes = (performance.now() - started) / 60_000;
  const result = await grade(task, root, config.sandbox);
  if (result.status === "failed") problem ||= result.output.slice(-2_000);
  return {
    task: task.name,
    skills: config.disabledSkills.length < SKILLS.length,
    solved: result.status === "passed",
    finished: state.status === "awaiting_approval",
    costUsd: totalCost(state).usd,
    minutes,
    requests: state.usage.reduce((sum, { requests }) => sum + requests, 0),
    testRevisions: state.acceptance?.revisions.length ?? 0,
    unconfirmedTests: state.acceptance?.files.filter(({ confirmed }) => !confirmed).length ?? 0,
    problem,
    directory: root,
  };
}

export function summarize(results: EvalResult[], skills: boolean): string {
  const solved = results.filter((result) => result.solved).length;
  const wrong = results.filter((result) => result.finished && !result.solved).length;
  const cost = results.reduce((sum, { costUsd }) => sum + costUsd, 0);
  return `${skills ? "With" : "Without"} skills: solved ${solved} of ${results.length}, wrongly claimed success ${wrong} times, $${cost.toFixed(2)}${solved ? `, $${(cost / solved).toFixed(2)} per solved task` : ""}`;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      backend: { type: "string" },
      model: { type: "string" },
      effort: { type: "string" },
      "max-cost": { type: "string" },
      repeat: { type: "string" },
      sandbox: { type: "string" },
      "no-skills": { type: "boolean" },
      "compare-skills": { type: "boolean" },
      yes: { type: "boolean" },
    },
  });
  const tasks = loadTasks(positionals);
  const repeat = Number(values.repeat ?? 1);
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error("--repeat must be a positive whole number");
  const config = parseConfig({
    ...(values.backend && { backend: values.backend }),
    ...(values.model && { model: values.model }),
    ...(values.effort && { effort: values.effort }),
    maxCostUsd: Number(values["max-cost"] ?? 10),
    testCommand: TEST_COMMAND,
    sandbox: { image: values.sandbox ?? "node:24-alpine" },
  });
  // Everything else stays the same, so a difference between the two is the effect of the skills.
  const withoutSkills = { ...config, disabledSkills: [...SKILLS] };
  const variants = values["compare-skills"] ? [config, withoutSkills] : [values["no-skills"] ? withoutSkills : config];
  const runs = tasks.length * repeat * variants.length;
  console.log(`${runs} runs with ${config.model} at ${config.effort} effort, at most about $${config.maxCostUsd} each at API prices`);
  if (!values.yes) {
    console.log(`This ${config.backend === "api" ? "calls the Claude API and costs real money" : "counts towards the usage limits of your Claude plan"}. Add --yes to go ahead.`);
    return;
  }
  const results: EvalResult[] = [];
  for (let round = 1; round <= repeat; round++) {
    for (const [task, variant] of tasks.flatMap((each) => variants.map((settings) => [each, settings] as const))) {
      console.log(`\n=== ${task.name} (${round}/${repeat})${variant === withoutSkills ? ", without skills" : ""}`);
      const llmFor = (state: RunState, save: () => void) =>
        new (config.backend === "api" ? ClaudeLlm : ClaudeCodeLlm)(config, {
          beforeRequest: () => assertWithinBudget(state, config.maxCostUsd),
          onUsage: (model, tokens, cost) => {
            recordUsage(state, model, tokens, cost);
            save();
            console.log(`    ${costLine(state)}`);
          },
        });
      results.push(await evaluate(task, variant, llmFor, console.log));
    }
  }
  console.log();
  console.table(
    results.map(({ task, skills, solved, finished, costUsd, minutes, requests, testRevisions, unconfirmedTests }) => ({
      task, skills, solved, finished, cost: `$${costUsd.toFixed(2)}`, minutes: minutes.toFixed(1), requests, testRevisions, unconfirmedTests,
    })),
  );
  for (const skills of new Set(results.map((result) => result.skills))) console.log(summarize(results.filter((result) => result.skills === skills), skills));
  if (variants.length > 1) console.log("With few runs, a difference of one or two solved tasks can be chance. Use --repeat to be surer.");
  const directory = path.join(import.meta.dirname, "results");
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify({ config, results }, null, 2));
  console.log(`Saved to ${file}`);
}

if (process.argv[1] === import.meta.filename) await main();
