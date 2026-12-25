import { goOnSignal, issueRunId, PIPELINE_FACTS_EVENT } from "../../../shared/kernel/run-signals";
import type { DaemonPorts, WaitingRun } from "../daemon-ports";
import { DAEMON_APPROVED_POOL, onMachine } from "./daemon-journal";

async function lastDispatch(ports: DaemonPorts, issue: number) {
  const journal = await ports.durability.journal.read(issueRunId(issue));
  const entries = journal.ok ? journal.value : [];
  const spawn = entries.filter((e) => e.type === "daemon.spawn").at(-1);
  const last = entries.filter((e) => e === spawn || e.type === "daemon.reap").at(-1);
  return { spawn, waits: last?.type === "daemon.reap" && last.data.result === "waiting" };
}

/** Only `merge` waits for its PR: at a later stage the PR is merged, and that approves nothing. */
async function mergedByPerson(ports: DaemonPorts, run: WaitingRun): Promise<boolean> {
  if (run.stage !== "merge") return false;
  const journal = await ports.durability.journal.read(run.runId);
  const facts = journal.ok ? journal.value.filter((e) => e.type === PIPELINE_FACTS_EVENT) : [];
  const pr = /\/pull\/(\d+)$/.exec(String(facts.at(-1)?.data.prUrl ?? ""));
  if (!pr) return false;
  const merged = await ports.issues.isPrMerged(Number(pr[1]));
  return merged.ok && merged.value;
}

/** Queues each waiting run that a person has approved, or whose pull request a person has merged. */
export async function queueApprovedRuns(ports: DaemonPorts, noGithub: boolean): Promise<void> {
  for (const run of await ports.workers.waitingRuns()) {
    const { spawn, waits } = await lastDispatch(ports, run.issue);
    if (!spawn || !waits) continue;
    const approved = await ports.durability.signals.take(run.runId, goOnSignal(run.stage));
    const go = approved.ok && approved.value !== null;
    if (!go && (noGithub || !(await mergedByPerson(ports, run)))) continue;
    const { title, template } = spawn.data;
    await ports.durability.queue.enqueue({
      pool: onMachine(DAEMON_APPROVED_POOL, ports.machine),
      runId: issueRunId(run.issue),
      dedupeKey: `issue:${run.issue}:resume`,
      payload: { issue: run.issue, title, template, retryAttempt: 0, attempts: [], resume: true },
    });
  }
}

/** True when a queued run no longer waits, because a person typed `pipeline resume` meanwhile. */
export async function goesOnElsewhere(ports: DaemonPorts, issue: number): Promise<boolean> {
  const { waits } = await lastDispatch(ports, issue);
  return waits && (await ports.workers.waitingRun(issue)) === null;
}
