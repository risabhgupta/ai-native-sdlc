import { checkOutBranch } from "./build.ts";
import { required, type Context } from "./context.ts";
import { reopen } from "./engine.ts";
import { moveIssue } from "./stages.ts";

/**
 * Looks at the pull request of a delivered run. Records how it ended, or sends the run back to work
 * on failed checks and change requests. Returns whether there was anything to do.
 */
export async function followUp(context: Context): Promise<boolean> {
  const { state, config, workspace, codeHost, save, log } = context;
  if (state.status !== "done" || !state.prUrl) throw new Error(`Run ${state.id} has no delivered pull request`);
  if (state.outcome) return false;
  const status = await codeHost.inspect(workspace, state.prUrl);

  if (status.state !== "OPEN") {
    if (status.state === "MERGED") await moveIssue(context, config.jira.transitions.done);
    state.outcome = status.state === "MERGED" ? "merged" : "closed";
    save();
    log(`  Pull request ${state.outcome}: ${state.prUrl}`);
    return true;
  }

  const { followUps } = state;
  const requests = status.requests.filter(({ id }) => !followUps.commentIds.includes(id));
  // While checks are still running, more of them may fail; take them all at once.
  const failures = status.checksPending || followUps.failedShas.includes(status.headSha) ? [] : status.failedChecks;
  if (requests.length === 0 && failures.length === 0) return false;
  if (followUps.count >= config.maxFollowUps) {
    log(`  ${state.prUrl} needs attention, but the limit of ${config.maxFollowUps} follow-ups is reached`);
    return false;
  }

  // Someone may have pushed to the pull request in the meantime.
  await checkOutBranch(context);
  await workspace.assertClean();
  await workspace.git("fetch", "origin", required(state, "branch"));
  await workspace.git("merge", "--ff-only", "FETCH_HEAD");

  followUps.count += 1;
  followUps.commentIds.push(...requests.map(({ id }) => id));
  if (failures.length > 0) followUps.failedShas.push(status.headSha);
  log(`  Following up on ${requests.length} change requests and ${failures.length} failed checks`);
  await reopen(context, {
    ...(requests.length > 0 && { feedback: requests.map(({ author, text }) => `Requested by ${author}:\n${text}`).join("\n\n") }),
    ...(failures.length > 0 && { ciFailures: failures.map(({ name, log: output }) => `Check "${name}" failed:\n${output}`).join("\n\n") }),
  });
  return true;
}
