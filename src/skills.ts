import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as z from "zod";

export const SKILLS = [
  "planning",
  "designing",
  "critiquing",
  "writing-acceptance-tests",
  "implementing",
  "debugging",
  "reviewing-code",
  "writing-pull-requests",
  "learning-lessons",
] as const;
export type SkillName = (typeof SKILLS)[number];

/** Where a repository keeps its own additions to the skills. Only people write here. */
export const PROJECT_SKILLS = ".sdlc-skills";
const LESSONS_FILE = "lessons.json";
const MAX_LESSONS_PER_SKILL = 10;
const MAX_LESSON_LENGTH = 300;

// Next to both src/ and dist/.
const BUILT_IN = path.join(import.meta.dirname, "..", "skills");

const LessonSchema = z.strictObject({
  id: z.string().regex(/^L\d+$/),
  skill: z.enum(SKILLS),
  text: z.string().min(1).max(MAX_LESSON_LENGTH),
  /** How many finished runs it was judged to have helped or harmed. */
  helpful: z.number().int().min(0),
  harmful: z.number().int().min(0),
  /** The run it was learned from. */
  source: z.string(),
});
export type Lesson = z.infer<typeof LessonSchema>;

export const ProposalSchema = z.object({
  add: z.array(
    z.object({
      skill: z.enum(SKILLS),
      text: z.string().describe("One instruction with its reason, in one or two sentences"),
      evidence: z.string().describe("What happened in this run that shows the need for it"),
    }),
  ),
  helpful: z.array(z.string()).describe("Ids of existing lessons that helped in this run"),
  harmful: z.array(z.string()).describe("Ids of existing lessons that led to a correction"),
});
export type Proposal = z.infer<typeof ProposalSchema>;

/** The instructions for each step: built-in skills, the repository's own guidance, and lessons from earlier runs. */
export class Skills {
  readonly lessons: Lesson[];
  readonly #directory: string;
  readonly #texts: Map<SkillName, string>;
  readonly #disabled: ReadonlySet<SkillName>;

  constructor(root: string, disabled: readonly SkillName[] = []) {
    this.#directory = path.join(root, PROJECT_SKILLS);
    this.#disabled = new Set(disabled);
    this.#texts = new Map(SKILLS.map((name) => [name, parseSkill(name, readFileSync(path.join(BUILT_IN, name, "SKILL.md"), "utf8")).body]));
    this.lessons = this.#readLessons();
  }

  /** What to add to the system prompt of a step that uses these skills. */
  instructions(names: readonly SkillName[]): string {
    return names
      .filter((name) => !this.#disabled.has(name))
      .flatMap((name) => {
        const guidance = this.guidance(name);
        const lessons = this.activeLessons(name).map(({ id, text }) => `- [${id}] ${text}`);
        return [
          `<skill name="${name}">\n${this.#texts.get(name)}\n</skill>`,
          // The repository knows better than general advice.
          ...(guidance ? [`<project_guidance skill="${name}">\nThis takes precedence over the skill.\n${guidance}\n</project_guidance>`] : []),
          ...(lessons.length > 0 ? [`<lessons skill="${name}">\nLearned from earlier runs in this repository:\n${lessons.join("\n")}\n</lessons>`] : []),
        ];
      })
      .join("\n\n");
  }

  guidance(name: SkillName): string {
    const file = path.join(this.#directory, `${name}.md`);
    return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  }

  /** Lessons still given to the model: not those that did more harm than good, and only the best few. */
  activeLessons(name: SkillName): Lesson[] {
    const score = ({ helpful, harmful }: Lesson) => helpful - harmful;
    return this.lessons
      .filter((lesson) => lesson.skill === name && score(lesson) >= 0)
      .sort((a, b) => score(b) - score(a) || numberOf(b) - numberOf(a))
      .slice(0, MAX_LESSONS_PER_SKILL);
  }

  /** Merges what a person accepted. Entries are added or counted, never rewritten, so nothing learned gets lost. */
  accept({ add, helpful, harmful }: Proposal, source: string): string {
    const count = (ids: string[], field: "helpful" | "harmful") => {
      for (const lesson of this.lessons) if (ids.includes(lesson.id)) lesson[field] += 1;
    };
    count(helpful, "helpful");
    count(harmful, "harmful");
    let next = Math.max(0, ...this.lessons.map(numberOf));
    for (const { skill, text } of add) {
      if (!this.lessons.some((lesson) => lesson.skill === skill && lesson.text === text)) {
        this.lessons.push({ id: `L${++next}`, skill, text, helpful: 0, harmful: 0, source });
      }
    }
    const file = path.join(this.#directory, LESSONS_FILE);
    mkdirSync(this.#directory, { recursive: true });
    writeFileSync(file, `${JSON.stringify({ lessons: this.lessons }, null, 2)}\n`);
    return file;
  }

  #readLessons(): Lesson[] {
    const file = path.join(this.#directory, LESSONS_FILE);
    if (!existsSync(file)) return [];
    const result = z.strictObject({ lessons: z.array(LessonSchema) }).safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!result.success) throw new Error(`Invalid ${PROJECT_SKILLS}/${LESSONS_FILE}:\n${z.prettifyError(result.error)}`);
    return result.data.lessons;
  }
}

const numberOf = ({ id }: Lesson) => Number(id.slice(1));

/** Keeps what may be shown to a person for approval. Lessons never carry addresses, which have no use but misuse. */
export function usableProposal({ add, helpful, harmful }: Proposal, lessons: Lesson[]): Proposal {
  const known = new Set(lessons.map(({ id }) => id));
  return {
    add: add
      .map((lesson) => ({ ...lesson, text: lesson.text.replace(/\s+/g, " ").trim() }))
      .filter(({ text }) => text && text.length <= MAX_LESSON_LENGTH && !/[<>]|:\/\//.test(text)),
    helpful: helpful.filter((id) => known.has(id) && !harmful.includes(id)),
    harmful: harmful.filter((id) => known.has(id)),
  };
}

/** Reads a SKILL.md file in the Agent Skills format: https://agentskills.io/specification */
export function parseSkill(name: string, source: string): { description: string; body: string } {
  const [, header = "", body = ""] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source) ?? [];
  const fields = new Map(header.split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]));
  const description = fields.get("description");
  if (fields.get("name") !== name || !description || !body.trim()) throw new Error(`Skill ${name} has an invalid SKILL.md`);
  return { description, body: body.trim() };
}
