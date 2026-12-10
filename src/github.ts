import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as z from "zod";
import type { Workspace } from "./workspace.ts";

const run = promisify(execFile);
const MAX_LOG = 10_000;
const MAX_FAILED_CHECKS = 5;

export interface PullRequest {
  base: string;
  branch: string;
  title: string;
  body: string;
}

export interface PullRequestStatus {
  state: "OPEN" | "MERGED" | "CLOSED";
  headSha: string;
  checksPending: boolean;
  failedChecks: { name: string; log: string }[];
  /** Change requests from people with write access to the repository. */
  requests: { id: string; author: string; text: string }[];
}

export interface CodeHost {
  /** Pushes the branch and returns the URL of its open pull request, creating one if needed. */
  publish(workspace: Workspace, pullRequest: PullRequest): Promise<string>;
  push(workspace: Workspace, branch: string): Promise<void>;
  inspect(workspace: Workspace, url: string): Promise<PullRequestStatus>;
}

const CommentSchema = z.object({
  id: z.string(),
  author: z.object({ login: z.string() }).nullable(),
  authorAssociation: z.string(),
  body: z.string(),
});
const StatusSchema = z.object({
  number: z.number(),
  state: z.enum(["OPEN", "MERGED", "CLOSED"]),
  headRefOid: z.string(),
  statusCheckRollup: z
    .array(
      z.object({
        // Check runs have a name, status and conclusion; commit statuses a context and state.
        name: z.string().optional(),
        status: z.string().optional(),
        conclusion: z.string().nullish(),
        detailsUrl: z.string().nullish(),
        context: z.string().optional(),
        state: z.string().optional(),
      }),
    )
    .nullable(),
  comments: z.array(CommentSchema),
  reviews: z.array(CommentSchema.extend({ state: z.string() })),
});
const InlineCommentsSchema = z.array(
  z.object({
    id: z.number(),
    user: z.object({ login: z.string() }).nullable(),
    author_association: z.string(),
    path: z.string(),
    line: z.number().nullish(),
    body: z.string(),
  }),
);

const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const FAILED = new Set(["FAILURE", "TIMED_OUT", "STARTUP_FAILURE", "ERROR"]);
/** Marks an ordinary pull request comment as meant for this tool. */
const COMMAND = /^\s*\/sdlc\s+/;

/** Uses the GitHub CLI, so it needs no token of its own. */
export class GitHub implements CodeHost {
  async publish(workspace: Workspace, { base, branch, title, body }: PullRequest): Promise<string> {
    await this.push(workspace, branch);
    const open = await gh(workspace, "pr", "list", "--head", branch, "--state", "open", "--json", "url");
    const [existing] = z.array(z.object({ url: z.string() })).parse(JSON.parse(open));
    if (existing) return existing.url;
    return gh(workspace, "pr", "create", "--base", base, "--head", branch, "--title", title, "--body", body);
  }

  async push(workspace: Workspace, branch: string): Promise<void> {
    await workspace.git("push", "-u", "origin", branch);
  }

  async inspect(workspace: Workspace, url: string): Promise<PullRequestStatus> {
    const fields = "number,state,headRefOid,statusCheckRollup,comments,reviews";
    const pullRequest = JSON.parse(await gh(workspace, "pr", "view", url, "--json", fields));
    const { number } = z.object({ number: z.number() }).parse(pullRequest);
    const inline = await gh(workspace, "api", "--paginate", "--slurp", `repos/{owner}/{repo}/pulls/${number}/comments`);
    const status = parseStatus(pullRequest, (JSON.parse(inline) as unknown[]).flat());
    const failedChecks = await Promise.all(
      status.failedChecks.slice(0, MAX_FAILED_CHECKS).map(async ({ name, jobId }) => ({
        name,
        log: jobId
          ? await gh(workspace, "run", "view", "--job", jobId, "--log-failed").then((log) => log.slice(-MAX_LOG), () => "Log not available")
          : "Log not available",
      })),
    );
    return { ...status, failedChecks };
  }
}

async function gh(workspace: Workspace, ...args: string[]): Promise<string> {
  return (await run("gh", args, { cwd: workspace.root, maxBuffer: 50_000_000 })).stdout.trim();
}

export function parseStatus(
  pullRequest: unknown,
  inlineComments: unknown,
): Omit<PullRequestStatus, "failedChecks"> & { failedChecks: { name: string; jobId: string | undefined }[] } {
  const { state, headRefOid, statusCheckRollup, comments, reviews } = StatusSchema.parse(pullRequest);
  const checks = (statusCheckRollup ?? []).map((check) => ({
    name: check.name ?? check.context ?? "unnamed check",
    pending: check.status ? check.status !== "COMPLETED" : check.state === "PENDING" || check.state === "EXPECTED",
    failed: FAILED.has(check.conclusion ?? "") || FAILED.has(check.state ?? ""),
    jobId: /\/actions\/runs\/\d+\/job\/(\d+)/.exec(check.detailsUrl ?? "")?.[1],
  }));
  const login = (author: { login: string } | null) => author?.login ?? "unknown";
  return {
    state,
    headSha: headRefOid,
    checksPending: checks.some(({ pending }) => pending),
    failedChecks: checks.filter(({ failed }) => failed).map(({ name, jobId }) => ({ name, jobId })),
    requests: [
      ...comments
        .filter(({ authorAssociation, body }) => TRUSTED.has(authorAssociation) && COMMAND.test(body))
        .map(({ id, author, body }) => ({ id, author: login(author), text: body.replace(COMMAND, "") })),
      ...reviews
        .filter((review) => TRUSTED.has(review.authorAssociation) && review.state === "CHANGES_REQUESTED" && review.body.trim())
        .map(({ id, author, body }) => ({ id, author: login(author), text: body })),
      ...InlineCommentsSchema.parse(inlineComments)
        .filter(({ author_association }) => TRUSTED.has(author_association))
        .map(({ id, user, path, line, body }) => ({
          id: String(id),
          author: login(user),
          text: `${path}${line ? `:${line}` : ""}: ${body}`,
        })),
    ],
  };
}
