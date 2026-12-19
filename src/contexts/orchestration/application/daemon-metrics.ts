import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { DaemonPorts } from "../daemon-ports";
import {
  computeDaemonMetrics,
  type DaemonMetricsReport,
  toMetricsJsonPayload,
} from "../domain/daemon-metrics";
import { renderMetricsHuman } from "../domain/daemon-render";
import { assessQueueStability, type QueueStabilityReport } from "../domain/queue-stability";
import { readDaemonJournalEvents } from "./daemon-journal";

export interface DaemonMetricsResult {
  readonly report: DaemonMetricsReport | null;
  readonly queueStability?: QueueStabilityReport;
  readonly output: string;
}

/** `shipwright daemon metrics`: aggregates DORA, DX & PatchGuard queue stability from `RunJournal` + legacy events. */
export async function runDaemonMetrics(
  ports: DaemonPorts,
  opts: { readonly periodDays: number; readonly json: boolean },
): Promise<Result<DaemonMetricsResult, AdapterError>> {
  const [journalRes, legacyRes] = await Promise.all([
    readDaemonJournalEvents(ports.durability),
    ports.obs.readLegacyEvents(),
  ]);
  if (!legacyRes.ok) return legacyRes;
  const journalEvents = journalRes.ok ? journalRes.value : [];
  const legacyEvents = legacyRes.value;
  if (journalEvents.length === 0 && legacyEvents === null) {
    return err({
      kind: "not_found",
      message: "No events found. Run shipwright pipeline or shipwright daemon first.",
    });
  }
  const combined = [...(legacyEvents ?? []), ...journalEvents];
  const nowSec = Math.floor(ports.now() / 1000);
  const report = computeDaemonMetrics(combined, opts.periodDays, nowSec);
  if (!report) {
    return ok({
      report: null,
      output: opts.json ? "{}" : `No events in the last ${opts.periodDays} day(s)`,
    });
  }
  const queueStability = assessQueueStability({
    arrivalRatePerWindow: report.throughput.issues_processed,
    verifiedThroughputPerWindow: report.throughput.successes,
    windowHours: opts.periodDays * 24,
  });
  const output = opts.json
    ? JSON.stringify({ ...toMetricsJsonPayload(report), queue_stability: queueStability }, null, 2)
    : `${renderMetricsHuman(report, new Date(ports.now()).toISOString())}\nQueue Stability: ${queueStability.regime.toUpperCase()} — ${queueStability.reason}`;
  return ok({ report, queueStability, output });
}
