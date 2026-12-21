import type { DurabilityError, FenceToken } from "../../../shared/kernel/durability";
import { err, type Result } from "../../../shared/kernel/result";
import {
  isLedgerEntryType,
  type LedgerEntry,
  type LedgerEntryType,
  type LedgerReadResult,
  type RunIndexQuery,
  type RunSummary,
  validateRunId,
} from "../domain/ledger";
import type { LedgerPorts } from "../ledger-ports";

export interface AppendLedgerRequest {
  readonly fence: FenceToken;
  readonly type: string;
  readonly at?: string;
  readonly data: Readonly<Record<string, unknown>>;
}

/** Appends a typed, fenced entry to the Run Ledger after validating type and fence run ID. */
export async function appendLedgerEntry(
  ports: LedgerPorts,
  req: AppendLedgerRequest,
): Promise<Result<LedgerEntry, DurabilityError>> {
  if (!isLedgerEntryType(req.type)) {
    return err({
      kind: "failed",
      message: `Unsupported ledger entry type "${req.type}"`,
    });
  }
  const at = req.at ?? new Date(ports.now()).toISOString();
  return ports.ledger.append(req.fence, {
    type: req.type as LedgerEntryType,
    at,
    data: req.data,
  });
}

/** Reads entries for a run ID, validating `runId` first and returning explicit `scope`. */
export async function readRunLedger(
  ports: LedgerPorts,
  runId: string,
  afterSeq?: number,
): Promise<Result<LedgerReadResult, DurabilityError>> {
  const valid = validateRunId(runId);
  if (!valid.ok) {
    return err({ kind: "failed", message: valid.error.message });
  }
  return ports.ledger.read(valid.value, afterSeq);
}

/** Queries the read-only `RunIndex` for runs matching `{ issue, since, limit }`. */
export async function listLedgerRuns(
  ports: LedgerPorts,
  query: RunIndexQuery = {},
): Promise<Result<readonly RunSummary[], DurabilityError>> {
  return ports.index.listRuns(query);
}

/** Formats a `LedgerReadResult` for terminal display. */
export function formatLedgerRead(result: LedgerReadResult): string {
  const header = `Run ${result.runId} (scope: ${result.scope}, entries: ${result.entries.length})`;
  if (result.entries.length === 0) return `${header}\n(no entries)`;
  const lines = result.entries.map(
    (e) => `  #${e.seq} [${e.at}] ${e.type} ${JSON.stringify(e.data)}`,
  );
  return [header, ...lines].join("\n");
}

/** Formats a `RunSummary` list for terminal display. */
export function formatRunIndex(runs: readonly RunSummary[]): string {
  if (runs.length === 0) return "No ledger runs found.";
  return runs
    .map(
      (r) =>
        `${r.runId}  scope=${r.scope}  date=${r.date || "?"}  issue=${r.issue ?? "-"}  status=${r.outcomeStatus ?? "running"}  entries=${r.entryCount}`,
    )
    .join("\n");
}
