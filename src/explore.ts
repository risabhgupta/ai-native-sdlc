import * as z from "zod";
import type { LlmTool } from "./llm.ts";
import { isSecret } from "./protection.ts";
import type { Workspace } from "./workspace.ts";

const MAX_LISTED = 1_000;
const MAX_MATCHES = 200;
const MAX_LINE = 300;

const ListInput = z.object({ contains: z.string().optional().describe("Only paths containing this text") });
const SearchInput = z.object({
  pattern: z.string().describe("POSIX extended regular expression"),
  directory: z.string().optional().describe("Only search below this directory"),
});
const ReadInput = z.object({
  path: z.string(),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
});

/** Read-only access to tracked files for the model, remembering what it read in full. */
export class Explorer {
  /** Files whose whole content the model has seen. */
  readonly seen: Set<string>;
  readonly #workspace: Workspace;
  readonly #hidden: Set<string>;

  constructor(workspace: Workspace, { seen = [], hidden = [] }: { seen?: string[]; hidden?: string[] } = {}) {
    this.#workspace = workspace;
    this.seen = new Set(seen);
    this.#hidden = new Set(hidden);
  }

  get tools(): LlmTool[] {
    return [
      {
        name: "list_files",
        description: "List the repository's files, optionally only paths containing some text.",
        schema: ListInput,
        run: async (input) => this.#list(ListInput.parse(input)),
      },
      {
        name: "search",
        description: "Search file contents with a regular expression. Returns path:line:text. Use it to find definitions, callers and conventions.",
        schema: SearchInput,
        run: async (input) => this.#search(SearchInput.parse(input)),
      },
      {
        name: "read_file",
        description: "Read a file, or a range of its lines. Read every file you rely on rather than guessing what it contains.",
        schema: ReadInput,
        run: async (input) => this.#read(ReadInput.parse(input)),
      },
    ];
  }

  async #files(): Promise<string[]> {
    return (await this.#workspace.listFiles()).filter((file) => !this.#hidden.has(file));
  }

  async #list({ contains = "" }: z.infer<typeof ListInput>): Promise<string> {
    const files = (await this.#files()).filter((file) => file.includes(contains));
    return truncate(files, MAX_LISTED, "files") || "No files";
  }

  async #search({ pattern, directory }: z.infer<typeof SearchInput>): Promise<string> {
    let output: string;
    try {
      output = await this.#workspace.git(
        "grep", "-z", "-n", "-I", "-E", "-e", pattern, "--", directory ? `:(literal)${directory}` : ".",
      );
    } catch (error) {
      const { code, stderr } = error as { code?: unknown; stderr?: string };
      if (code === 1) return "No matches";
      throw new Error(`Search failed: ${stderr ?? String(error)}`);
    }
    const matches = output.split("\n").flatMap((line) => {
      const [file = "", number, text = ""] = line.split("\0");
      return isSecret(file) || this.#hidden.has(file) ? [] : [`${file}:${number}:${text.slice(0, MAX_LINE)}`];
    });
    return truncate(matches, MAX_MATCHES, "matches") || "No matches";
  }

  async #read({ path, startLine, endLine }: z.infer<typeof ReadInput>): Promise<string> {
    if (!(await this.#files()).includes(path)) throw new Error(`No such file: ${path}`);
    const content = this.#workspace.read(path);
    if (content === undefined) throw new Error(`${path} is binary or too large to read`);
    if (startLine === undefined && endLine === undefined) {
      this.seen.add(path);
      return content || "(empty file)";
    }
    return content.split("\n").slice((startLine ?? 1) - 1, endLine).join("\n");
  }
}

function truncate(lines: string[], limit: number, noun: string): string {
  const omitted = lines.length - limit;
  return lines.slice(0, limit).join("\n") + (omitted > 0 ? `\n[${omitted} more ${noun}; narrow it down]` : "");
}
