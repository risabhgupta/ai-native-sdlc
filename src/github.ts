import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as z from "zod";
import type { Workspace } from "./workspace.ts";

const run = promisify(execFile);

export interface PullRequest {
  base: string;
  branch: string;
  title: string;
  body: string;
}

export interface CodeHost {
  /** Pushes the branch and returns the URL of its open pull request, creating one if needed. */
  publish(workspace: Workspace, pullRequest: PullRequest): Promise<string>;
}

/** Uses the GitHub CLI, so it needs no token of its own. */
export class GitHub implements CodeHost {
  async publish(workspace: Workspace, { base, branch, title, body }: PullRequest): Promise<string> {
    const gh = async (...args: string[]) => (await run("gh", args, { cwd: workspace.root })).stdout.trim();
    await workspace.git("push", "-u", "origin", branch);
    const open = await gh("pr", "list", "--head", branch, "--state", "open", "--json", "url");
    const [existing] = z.array(z.object({ url: z.string() })).parse(JSON.parse(open));
    if (existing) return existing.url;
    return gh("pr", "create", "--base", base, "--head", branch, "--title", title, "--body", body);
  }
}
