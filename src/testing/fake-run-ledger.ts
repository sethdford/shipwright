import {
  filterRunSummaries,
  isLedgerEntryType,
  type LedgerEntry,
  type LedgerReadResult,
  type LedgerScope,
  type RunIndexPort,
  type RunIndexQuery,
  type RunLedgerPort,
  type RunSummary,
  summarizeRun,
  validateRunId,
} from "../contexts/observability";
import type { DurabilityError, FenceToken } from "../shared/kernel/durability";
import { err, ok, type Result } from "../shared/kernel/result";

type Durable<T> = Promise<Result<T, DurabilityError>>;

/** In-memory fake implementing `RunLedgerPort` + `RunIndexPort` with strict `validateRunId` enforcement (W2-08). */
export class FakeRunLedger implements RunLedgerPort, RunIndexPort {
  private readonly rows = new Map<string, LedgerEntry[]>();

  constructor(readonly scope: LedgerScope = "local") {}

  async append(fence: FenceToken, entry: Omit<LedgerEntry, "seq" | "runId">): Durable<LedgerEntry> {
    const idCheck = validateRunId(fence.workId);
    if (!idCheck.ok) return err({ kind: "failed", message: idCheck.error.message });
    if (!Number.isInteger(fence.epoch) || fence.epoch <= 0) {
      return err({ kind: "stale_fence", message: `Invalid fence epoch ${fence.epoch}` });
    }
    if (!isLedgerEntryType(entry.type)) {
      return err({ kind: "failed", message: `Unsupported ledger entry type "${entry.type}"` });
    }
    if (entry.type === "tool_call" && ("args" in entry.data || "rawArgs" in entry.data)) {
      return err({
        kind: "failed",
        message: "tool_call ledger entries must store argsHash (SHA-256), never raw args",
      });
    }
    const list = this.rows.get(idCheck.value) ?? [];
    const next: LedgerEntry = {
      runId: idCheck.value,
      seq: list.length + 1,
      type: entry.type,
      at: entry.at,
      data: entry.data,
    };
    list.push(next);
    this.rows.set(idCheck.value, list);
    return ok(next);
  }

  async read(runId: string, afterSeq = 0): Durable<LedgerReadResult> {
    const idCheck = validateRunId(runId);
    if (!idCheck.ok) return err({ kind: "failed", message: idCheck.error.message });
    const list = this.rows.get(idCheck.value) ?? [];
    return ok({
      scope: this.scope,
      runId: idCheck.value,
      entries: list.filter((e) => e.seq > afterSeq),
    });
  }

  async listRuns(query: RunIndexQuery = {}): Durable<readonly RunSummary[]> {
    const summaries: RunSummary[] = [];
    for (const [runId, list] of this.rows.entries()) {
      if (list.length > 0) summaries.push(summarizeRun(runId, this.scope, list));
    }
    return ok(filterRunSummaries(summaries, query));
  }
}
