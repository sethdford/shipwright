/** What a person answers to a run that waits, by the number of its issue (`pipeline approve --issue`). */
import type { Signal, Signals } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { RunEvent } from "../../../shared/kernel/run-history";
import {
  CANCEL_SIGNAL,
  goOnSignal,
  issueRunId,
  stoppedByPerson,
} from "../../../shared/kernel/run-signals";
import {
  daemonHistory,
  type RunSummary,
  sameRepo,
  summarizeRuns,
} from "../../../shared/kernel/run-summary";
import { type DecideOutcome, decide } from "../domain/pipeline-machine";
import type { PipelineState } from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";

const refuse = (message: string) => err({ kind: "failed" as const, message });

/** What a person typed: `7`, `#7`, or `acme/calc#7` when several repositories have such an issue. */
const numberOf = (issue: string): string => issue.slice(issue.lastIndexOf("#") + 1);
const repoIn = (issue: string): string => issue.slice(0, Math.max(0, issue.lastIndexOf("#")));

/**
 * The newest run of an issue, if it still works or waits. Of runs in several repositories the one
 * in `here` is meant, the repository in which the person typed the command.
 */
export function openRunOf(
  history: readonly RunEvent[],
  issue: string,
  here?: string,
): Result<RunSummary, AdapterError> {
  const [number, repo] = [numberOf(issue), repoIn(issue).toLowerCase()];
  const newest = new Map<string, RunSummary>();
  for (const run of summarizeRuns(history)) {
    if (numberOf(run.issue ?? "") === number) newest.set(run.repo ?? "", run);
  }
  const open = [...newest.values()].filter(
    (run) => /^(?:running|waiting)$/.test(run.status) && (!repo || run.repo === repo),
  );
  const [first, another] = open;
  if (!first) return refuse(`No run of issue ${repo}#${number} is open.`);
  const run = another ? open.find((r) => r.repo === here) : first;
  const names = open.map((r) => `${r.repo ?? ""}#${number}`).join(", ");
  return run ? ok(run) : refuse(`Several repositories have such a run; name one of ${names}.`);
}

export interface PersonAnswer {
  readonly kind: "approve" | "reject";
  readonly issue: string;
  /** The stage that the person looked at. Without it, the one where the run waits now. */
  readonly stage?: string;
  /** The repository in which the person is. */
  readonly here?: string;
  /** Why, for a rejection. */
  readonly text?: string;
}

export interface Answered {
  readonly runId: string;
  readonly stage: string;
}

/**
 * Answers the waiting run of an issue, and tells a daemon to go on with it. A rejection also stops
 * a run that still works.
 */
export async function answerRun(
  signals: Signals,
  history: readonly RunEvent[],
  answer: PersonAnswer,
  at: string,
): Promise<Result<Answered, AdapterError>> {
  const found = openRunOf(history, answer.issue, answer.here);
  if (!found.ok) return found;
  const run = found.value;
  const issue = numberOf(answer.issue);
  const stage = run.lastStage ?? "";
  const reason = answer.text?.trim() || "no reason given";
  const send = async (runId: string, name: string, payload: Signal["payload"]) => {
    const sent = await signals.send({ runId, name, payload: { ...payload, at } });
    return sent.ok ? ok({ runId: run.id, stage }) : refuse(sent.error.message);
  };
  if (run.status === "running") {
    if (answer.kind === "approve") {
      return refuse(`The run of issue #${issue} is working; it does not wait for a person.`);
    }
    // A daemon ends the process at once; without one the run ends before its next stage.
    const job = daemonHistory(history).active.find(
      (j) => String(j.issue) === issue && sameRepo(j.repo, run.repo),
    );
    await send(issueRunId(issue, job?.repo), CANCEL_SIGNAL, { reason });
    return send(run.id, CANCEL_SIGNAL, { reason });
  }
  if (answer.stage && answer.stage !== stage) {
    return refuse(`The run of issue #${issue} waits at ${stage}, not at ${answer.stage}.`);
  }
  const said =
    answer.kind === "approve"
      ? await send(run.id, `approve:${stage}`, { stage })
      : await send(run.id, CANCEL_SIGNAL, { reason });
  // Last, so that whoever goes on with the run finds the answer.
  return said.ok ? send(run.id, goOnSignal(stage), { stage }) : said;
}

/** How the run ends when a person told it to stop, or null when nobody did. */
export async function stoppedRun(
  state: PipelineState,
  { ports, emit }: { readonly ports: PipelinePorts; readonly emit: (line: string) => void },
): Promise<DecideOutcome | null> {
  const cancel = await ports.durability.signals.take(state.runId, CANCEL_SIGNAL);
  if (!cancel.ok || !cancel.value) return null;
  const reason = String(cancel.value.payload.reason ?? "no reason given");
  emit(stoppedByPerson.line(reason, "  "));
  return decide(state, { type: "signal_cancelled", reason });
}
