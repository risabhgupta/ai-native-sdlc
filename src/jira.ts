import * as z from "zod";

const IssueSchema = z.object({
  key: z.string(),
  fields: z.object({
    summary: z.string(),
    description: z.unknown(),
    project: z.object({ key: z.string() }),
    issuetype: z.object({ name: z.string(), hierarchyLevel: z.number().optional(), subtask: z.boolean() }),
  }),
});
export type JiraIssue = z.infer<typeof IssueSchema>;

const IssueTypesSchema = z.object({
  issueTypes: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      subtask: z.boolean(),
      hierarchyLevel: z.number().optional(),
    }),
  ),
});

const TransitionsSchema = z.object({
  transitions: z.array(z.object({ id: z.string(), name: z.string(), to: z.object({ name: z.string() }) })),
});

/** The hierarchy of a Jira issue: epic (1), standard issue (0) or sub-task (-1). */
export type Level = "epic" | "standard" | "subtask";

export function levelOf(type: { name: string; subtask: boolean; hierarchyLevel?: number | undefined }): Level {
  if (type.subtask || type.hierarchyLevel === -1) return "subtask";
  if ((type.hierarchyLevel ?? 0) >= 1 || type.name === "Epic") return "epic";
  return "standard";
}

export interface CreateIssue {
  projectKey: string;
  level: Level;
  summary: string;
  description: string;
  parentKey?: string;
}

const CommentSchema = z.object({
  id: z.string(),
  // Absent when the account has been deleted.
  author: z.object({ accountId: z.string() }).optional(),
  updateAuthor: z.object({ accountId: z.string() }).optional(),
  body: z.unknown(),
});

export interface JiraComment {
  id: string;
  /** Everyone who wrote or edited the comment, since an edit can change what it asks for. */
  authorIds: string[];
  text: string;
}

export interface Jira {
  getIssue(key: string): Promise<JiraIssue>;
  createIssue(issue: CreateIssue): Promise<string>;
  /** Returns the id of the new comment. */
  comment(key: string, text: string): Promise<string>;
  /** Recent comments, newest first. */
  recentComments(key: string): Promise<JiraComment[]>;
  /** Keys of matching issues, at most 50. */
  search(jql: string): Promise<string[]>;
  /** The account the credentials belong to. */
  myself(): Promise<{ accountId: string; displayName: string }>;
  /** Returns false if the workflow offers no such transition from the current status. */
  transition(key: string, name: string): Promise<boolean>;
}

export interface JiraCredentials {
  baseUrl: string;
  email: string;
  apiToken: string;
}

export function jiraCredentialsFromEnv(env: NodeJS.ProcessEnv): JiraCredentials {
  const { JIRA_BASE_URL: baseUrl, JIRA_EMAIL: email, JIRA_API_TOKEN: apiToken } = env;
  if (!baseUrl || !email || !apiToken) {
    throw new Error("Jira needs JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN (see .env.example)");
  }
  if (new URL(baseUrl).protocol !== "https:") throw new Error("JIRA_BASE_URL must use https");
  return { baseUrl, email, apiToken };
}

/** Jira Cloud REST API v3. */
export class JiraClient implements Jira {
  readonly #base: string;
  readonly #authorization: string;
  readonly #fetch: typeof fetch;

  constructor({ baseUrl, email, apiToken }: JiraCredentials, fetchImpl: typeof fetch = fetch) {
    this.#base = baseUrl.replace(/\/+$/, "");
    this.#authorization = `Basic ${Buffer.from(`${email}:${apiToken}`).toString("base64")}`;
    this.#fetch = fetchImpl;
  }

  async getIssue(key: string): Promise<JiraIssue> {
    const fields = "summary,description,project,issuetype";
    return IssueSchema.parse(await this.#request("GET", `/issue/${encodeURIComponent(key)}?fields=${fields}`));
  }

  async createIssue({ projectKey, level, summary, description, parentKey }: CreateIssue): Promise<string> {
    const { issueTypes } = IssueTypesSchema.parse(
      await this.#request("GET", `/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes?maxResults=200`),
    );
    const candidates = issueTypes.filter((type) => levelOf(type) === level);
    const type = candidates.find(({ name }) => name === "Story" || name === "Epic") ?? candidates[0];
    if (!type) throw new Error(`Jira project ${projectKey} has no ${level} issue type you can create`);
    const created = await this.#request("POST", "/issue", {
      fields: {
        project: { key: projectKey },
        issuetype: { id: type.id },
        summary: summary.replace(/\s+/g, " ").slice(0, 255),
        description: textToAdf(description),
        ...(parentKey && { parent: { key: parentKey } }),
      },
    });
    return z.object({ key: z.string() }).parse(created).key;
  }

  async comment(key: string, text: string): Promise<string> {
    const path = `/issue/${encodeURIComponent(key)}/comment`;
    return z.object({ id: z.string() }).parse(await this.#request("POST", path, { body: textToAdf(text) })).id;
  }

  async recentComments(key: string): Promise<JiraComment[]> {
    const path = `/issue/${encodeURIComponent(key)}/comment?orderBy=-created&maxResults=100`;
    const { comments } = z.object({ comments: z.array(CommentSchema) }).parse(await this.#request("GET", path));
    return comments.map(({ id, author, updateAuthor, body }) => ({
      id,
      authorIds: [author, updateAuthor].map((user) => user?.accountId ?? "unknown"),
      text: adfToText(body),
    }));
  }

  async search(jql: string): Promise<string[]> {
    const query = new URLSearchParams({ jql, fields: "summary", maxResults: "50" });
    const result = await this.#request("GET", `/search/jql?${query}`);
    return z.object({ issues: z.array(z.object({ key: z.string() })) }).parse(result).issues.map(({ key }) => key);
  }

  async myself(): Promise<{ accountId: string; displayName: string }> {
    return z.object({ accountId: z.string(), displayName: z.string() }).parse(await this.#request("GET", "/myself"));
  }

  async transition(key: string, name: string): Promise<boolean> {
    const path = `/issue/${encodeURIComponent(key)}/transitions`;
    const { transitions } = TransitionsSchema.parse(await this.#request("GET", path));
    const wanted = name.toLowerCase();
    const match = transitions.find((t) => t.name.toLowerCase() === wanted || t.to.name.toLowerCase() === wanted);
    if (!match) return false;
    await this.#request("POST", path, { transition: { id: match.id } });
    return true;
  }

  async #request(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    const response = await this.#fetch(`${this.#base}/rest/api/3${path}`, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: this.#authorization,
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Jira ${method} ${path} failed with ${response.status}: ${text.slice(0, 500)}`);
    }
    return text ? JSON.parse(text) : undefined;
  }
}

interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
}

/** Text to Atlassian Document Format, with "# " lines as headings and consecutive "- " lines as a bullet list. */
export function textToAdf(text: string): AdfNode & { version: 1 } {
  const content: AdfNode[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const heading = /^(#{1,6}) (.+)$/.exec(line);
    if (heading?.[1] && heading[2]) {
      content.push({ type: "heading", attrs: { level: heading[1].length }, content: [{ type: "text", text: heading[2] }] });
      continue;
    }
    const bullet = /^\s*- (.+)$/.exec(line);
    const paragraph: AdfNode = { type: "paragraph", content: [{ type: "text", text: bullet?.[1] ?? line }] };
    if (!bullet) {
      content.push(paragraph);
      continue;
    }
    let list = content.at(-1);
    if (list?.type !== "bulletList") {
      list = { type: "bulletList", content: [] };
      content.push(list);
    }
    list.content?.push({ type: "listItem", content: [paragraph] });
  }
  return { type: "doc", version: 1, content };
}

const BLOCKS = new Set(["paragraph", "heading", "codeBlock", "rule", "tableRow"]);

export function adfToText(value: unknown): string {
  const visit = (node: AdfNode): string => {
    if (node.type === "text") return node.text ?? "";
    if (node.type === "hardBreak") return "\n";
    // Mentions, emoji and smart links keep their text in attributes.
    const attribute = node.attrs?.["text"] ?? node.attrs?.["url"];
    const inner = node.content?.map(visit).join("") ?? (typeof attribute === "string" ? attribute : "");
    if (node.type === "listItem" || node.type === "taskItem") return `- ${inner.trimEnd()}\n`;
    return BLOCKS.has(node.type) ? `${inner}\n` : inner;
  };
  if (typeof value === "string") return value;
  return value && typeof value === "object" ? visit(value as AdfNode).trim() : "";
}
