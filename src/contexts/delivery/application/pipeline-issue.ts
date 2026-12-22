import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import type { PipelineIssue, PipelinePorts } from "../pipeline-ports";

/** The part of a stage's context that reading an issue needs. */
export interface IssueSource {
  readonly opts: { readonly noGithub: boolean };
  readonly ports: Pick<PipelinePorts, "githubReader" | "sleep">;
  readonly emit: (line: string) => void;
}

export interface Assignment {
  readonly goal: string;
  readonly body: string;
  readonly labels: readonly string[];
}

const READS = 3;
const PAUSE_MS = 2000;

/** One refused call is no reason to give up a run, so GitHub is asked a few times. */
async function readIssue(ctx: IssueSource, number: number) {
  const { githubReader, sleep } = ctx.ports;
  let res: Result<PipelineIssue, AdapterError> = err({
    kind: "auth",
    message: "`gh` is not installed or not signed in",
  });
  if (!(await githubReader.isAvailable())) return res;
  for (let read = 1; read <= READS; read++) {
    res = await githubReader.getIssue(number);
    if (res.ok || res.error.kind === "not_found") return res;
    if (read < READS) await sleep?.(PAUSE_MS * read);
  }
  return res;
}

/**
 * What the run has to do: the goal that a person typed and the text of its issue. Without a goal an
 * unreadable issue ends the run: the agents would build something, at full cost, without having been
 * told what, and nobody would know whether the issue is still open.
 */
export async function readAssignment(
  state: PipelineState,
  ctx: IssueSource,
): Promise<Result<Assignment, AdapterError>> {
  const given = { goal: state.goal, body: state.issueBody, labels: state.issueLabels };
  if (!state.issueNumber || ctx.opts.noGithub) return ok(given);
  const issue = await readIssue(ctx, Number(state.issueNumber));
  if (!issue.ok) {
    const message = `issue #${state.issueNumber} could not be read: ${issue.error.message}`;
    if (!given.goal) return err({ ...issue.error, message });
    ctx.emit(`  ⚠ ${message} (going on with the goal alone)`);
    return ok(given);
  }
  const { number, title, body, labels, state: status } = issue.value;
  // A closed issue is done or dropped: running agents on it only burns budget (#9060 runs 3-6).
  if (status === "closed") {
    const message = `issue #${number} is closed; not starting a pipeline (reopen it to run)`;
    return err({ kind: "failed", message });
  }
  ctx.emit(`  Fetched Issue #${number}: ${title}`);
  return ok({
    goal: given.goal || title,
    body: given.body || body,
    labels: [...new Set([...given.labels, ...labels])],
  });
}
