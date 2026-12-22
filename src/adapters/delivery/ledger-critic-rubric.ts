import { join } from "node:path";
import type { CriticRubricPort, HistoricalFailureSignal } from "../../contexts/delivery";
import type { LedgerEntry } from "../../contexts/observability";
import { ArchiveRunLedger } from "../observability/archive-run-ledger";

function ledgerRootFromEnv(env: Readonly<Record<string, string | undefined>>): string {
  if (env.SHIPWRIGHT_LEDGER_DIR?.trim()) return env.SHIPWRIGHT_LEDGER_DIR.trim();
  const stateDir =
    env.SHIPWRIGHT_STATE_DIR?.trim() || (env.HOME ? join(env.HOME, ".shipwright") : "");
  return stateDir ? join(stateDir, "ledger") : "";
}

function recordSignal(
  counts: Map<string, { count: number; sample: string }>,
  kind: string,
  sample: string,
): void {
  const prev = counts.get(kind);
  if (prev) {
    prev.count += 1;
    return;
  }
  counts.set(kind, { count: 1, sample });
}

const GOOD_ENDS = new Set(["", "succeeded", "complete", "passed"]);

/** What an entry of the ledger says went wrong: the signal and an example of it. */
function signalOf(e: LedgerEntry): readonly [string, string] | null {
  const text = (key: string, otherwise: string): string => {
    const value = e.data[key];
    return typeof value === "string" ? value : otherwise;
  };
  if (e.type === "fence_violation") {
    const rule = text("rule", "fence");
    return [`fence_violation:${rule}`, text("detail", rule)];
  }
  if (e.type === "outcome") {
    const status = text("status", "");
    return GOOD_ENDS.has(status) ? null : [`outcome:${status}`, text("reason", status)];
  }
  if (e.type === "iteration" && e.data.testsPassed === false) {
    const verdict = text("verdict", "test_failure");
    return [`iteration:${verdict}`, verdict];
  }
  return null;
}

function collectEntrySignals(
  entries: readonly LedgerEntry[],
  counts: Map<string, { count: number; sample: string }>,
): void {
  for (const e of entries) {
    const signal = signalOf(e);
    if (signal) recordSignal(counts, ...signal);
  }
}

/**
 * Reads recurring failure signatures from the durable Run Ledger (`ArchiveRunLedger`) so the
 * Probe-and-Resume Execution Critic receives repo-specific adversarial rubric checks (Move 4).
 */
export class LedgerCriticRubricAdapter implements CriticRubricPort {
  constructor(private readonly env: Readonly<Record<string, string | undefined>>) {}

  async loadRecentFailures(limit = 20): Promise<readonly HistoricalFailureSignal[]> {
    const rootDir = ledgerRootFromEnv(this.env);
    if (!rootDir) return [];
    const archive = new ArchiveRunLedger({ rootDir, scope: "local" });
    const runs = await archive.listRuns({ limit });
    if (!runs.ok || runs.value.length === 0) return [];
    const counts = new Map<string, { count: number; sample: string }>();
    for (const run of runs.value) {
      const readRes = await archive.read(run.runId);
      if (readRes.ok) collectEntrySignals(readRes.value.entries, counts);
    }
    return [...counts.entries()].map(([kind, v]) => ({ kind, count: v.count, sample: v.sample }));
  }
}
