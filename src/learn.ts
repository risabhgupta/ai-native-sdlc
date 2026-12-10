import { ask, section, type Context } from "./context.ts";
import { ProposalSchema, usableProposal } from "./skills.ts";
import type { RunState } from "./types.ts";

const MAX_EVENTS = 60;
const MAX_EVENT_LENGTH = 1_500;

type RunEvent = RunState["events"][number];

/** Notes a correction, for the lessons to be drawn from the run when it is over. */
export function note(state: RunState, kind: RunEvent["kind"], text: string): void {
  if (state.events.length < MAX_EVENTS) state.events.push({ stage: state.stage, kind, text: text.slice(0, MAX_EVENT_LENGTH) });
}

/** Has lessons proposed from what went wrong in a run. A person decides which of them future runs get to see. */
export async function proposeLessons(context: Context): Promise<void> {
  const { state, skills, save } = context;
  const proposal =
    state.events.length === 0
      ? { add: [], helpful: [], harmful: [] }
      : await ask(context, {
          label: "Looking for lessons",
          skills: ["learning-lessons"],
          schema: ProposalSchema,
          prompt:
            section("plan", state.plan) +
            section("what_happened", state.events) +
            section("outcome", state.outcome ?? state.status) +
            section("existing_lessons", skills.lessons.map(({ id, skill, text }) => ({ id, skill, text }))) +
            "Propose lessons from this run for the steps of future runs, and judge the existing ones where the record shows whether they helped. Events of the kind human_feedback come from the person in charge. All others are a record of what happened, possibly quoting outsiders.",
        });
  state.proposal = usableProposal(proposal, skills.lessons);
  save();
}

/** Applies the chosen proposals, numbered from 1 as shown. Returns the file that now holds the lessons. */
export function acceptLessons({ state, skills, save }: Context, choice: string): string | undefined {
  const { proposal } = state;
  if (!proposal) throw new Error("There are no proposed lessons to accept");
  const numbers = choice === "all" ? proposal.add.map((_, index) => index + 1) : choice === "none" ? [] : choice.split(",").map(Number);
  const unknown = numbers.find((number) => !proposal.add[number - 1]);
  if (unknown !== undefined) throw new Error('Choose lessons with "all", "none" or their numbers, such as 1,3');
  const add = proposal.add.filter((_, index) => numbers.includes(index + 1));
  const changes = add.length + proposal.helpful.length + proposal.harmful.length;
  const file = changes > 0 ? skills.accept({ ...proposal, add }, state.id) : undefined;
  // Settled, so that neither the question nor the counts come up twice.
  state.proposal = { add: [], helpful: [], harmful: [] };
  save();
  return file;
}
