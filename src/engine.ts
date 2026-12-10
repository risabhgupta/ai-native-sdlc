import type { Context } from "./context.ts";
import { note } from "./learn.ts";
import { stages } from "./stages.ts";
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

export async function approve(context: Context, mode?: RunState["mode"]): Promise<void> {
  const { state } = context;
  assertAwaiting(state);
  if (mode) {
    if (state.stage !== "plan") throw new Error("The mode can only be changed while the plan is waiting for approval");
    state.mode = mode;
  }
  moveOn(state);
  await proceed(context);
}

/** Repeats the stage that is waiting, with the reviewer's feedback. */
export async function reject(context: Context, feedback: string): Promise<void> {
  assertAwaiting(context.state);
  if (!feedback.trim()) throw new Error("Rejecting needs feedback to act on");
  context.state.feedback = feedback;
  note(context.state, "human_feedback", feedback);
  await proceed(context);
}

/** Retries a failed stage, or continues a run that was interrupted, optionally with guidance. */
export async function resume(context: Context, feedback?: string): Promise<void> {
  const { state } = context;
  if (state.status === "awaiting_approval") throw new Error(`The ${state.stage} is waiting for approval: use approve or reject`);
  if (state.status === "done") throw new Error(`Run ${state.id} is already done`);
  if (feedback?.trim()) {
    state.feedback = feedback;
    note(state, "human_feedback", feedback);
  }
  await proceed(context);
}

/** Sends a delivered run back to work. The result waits for approval again before it is pushed. */
export async function reopen(context: Context, work: Pick<RunState, "feedback" | "ciFailures">): Promise<void> {
  const { state } = context;
  if (state.status !== "done") throw new Error(`Run ${state.id} is not done`);
  state.stage = "review";
  Object.assign(state, work);
  if (state.jira) state.jira.deliveryCommented = false;
  await proceed(context);
}

async function proceed(context: Context): Promise<void> {
  const { state, save } = context;
  state.status = "ready";
  delete state.error;
  // Whatever was asked in Jira has been answered.
  if (state.jira) delete state.jira.requestCommentId;
  save();
  await advance(context);
}

function assertAwaiting({ id, status }: RunState): void {
  if (status !== "awaiting_approval") throw new Error(`Run ${id} is not awaiting approval (status: ${status})`);
}

function moveOn(state: RunState): void {
  const next = STAGES.slice(STAGES.indexOf(state.stage) + 1).find((stage) => !stages[stage].skip?.(state));
  if (next) state.stage = next;
  else state.status = "done";
}
