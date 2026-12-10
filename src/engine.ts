import { stages, type Context } from "./stages.ts";
import { STAGES, type RunState } from "./types.ts";

/** Runs stages until one needs approval, one fails, or the run is done. */
export async function advance(context: Context): Promise<void> {
  const { state, save, log } = context;
  while (state.status === "ready") {
    const stage = stages[state.stage];
    log(`[${state.stage}]`);
    try {
      await stage.run(context);
    } catch (error) {
      state.status = "failed";
      state.error = error instanceof Error ? error.message : String(error);
      save();
      throw error;
    }
    delete state.feedback;
    if (stage.gate) state.status = "awaiting_approval";
    else moveOn(state);
    save();
  }
}

export async function approve(context: Context): Promise<void> {
  assertAwaiting(context.state);
  context.state.status = "ready";
  moveOn(context.state);
  context.save();
  await advance(context);
}

/** Repeats the stage that is waiting, with the reviewer's feedback. */
export async function reject(context: Context, feedback: string): Promise<void> {
  assertAwaiting(context.state);
  if (!feedback.trim()) throw new Error("Rejecting needs feedback to act on");
  context.state.feedback = feedback;
  context.state.status = "ready";
  context.save();
  await advance(context);
}

/** Retries a failed stage, or continues a run that was interrupted. */
export async function resume(context: Context): Promise<void> {
  const { state, save } = context;
  if (state.status === "awaiting_approval") throw new Error(`The ${state.stage} is waiting for approval: use approve or reject`);
  if (state.status === "done") throw new Error(`Run ${state.id} is already done`);
  state.status = "ready";
  delete state.error;
  save();
  await advance(context);
}

function assertAwaiting({ id, status }: RunState): void {
  if (status !== "awaiting_approval") throw new Error(`Run ${id} is not awaiting approval (status: ${status})`);
}

function moveOn(state: RunState): void {
  const next = STAGES[STAGES.indexOf(state.stage) + 1];
  if (next) state.stage = next;
  else state.status = "done";
}
