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
} from "../../contexts/observability";
import type {
  Durability,
  DurabilityError,
  FenceToken,
  JournalEntry,
} from "../../shared/kernel/durability";
import { err, ok, type Result } from "../../shared/kernel/result";
import { parseLedgerRecord, validateLedgerPayload } from "./ledger-schema";

type Durable<T> = Promise<Result<T, DurabilityError>>;

const INDEX_PREFIX = "ledger:";

/**
 * Run Ledger + RunIndex adapter backed by `Durability` (`RunJournal`, fenced per AGENTS.md).
 * Works identically over `InMemoryDurability`, `SqliteDurability`, and `PostgresDurability`.
 */
export class DurabilityRunLedger implements RunLedgerPort, RunIndexPort {
  private readonly knownRunIds = new Set<string>();

  constructor(
    private readonly durability: Durability,
    readonly scope: LedgerScope = "local",
    private readonly listKnownRunIds?: () => Promise<readonly string[]>,
  ) {}

  async append(fence: FenceToken, entry: Omit<LedgerEntry, "seq" | "runId">): Durable<LedgerEntry> {
    if (!isLedgerEntryType(entry.type)) {
      return err({ kind: "failed", message: `Unsupported ledger entry type "${entry.type}"` });
    }
    const payloadOk = validateLedgerPayload(entry.type, entry.data);
    if (!payloadOk.ok) return payloadOk;

    const appended = await this.durability.journal.append(fence, {
      type: `${INDEX_PREFIX}${entry.type}`,
      at: entry.at,
      data: entry.data,
    });
    if (!appended.ok) return appended;

    const idCheck = validateRunId(appended.value.runId);
    if (!idCheck.ok) {
      return err({ kind: "failed", message: idCheck.error.message });
    }
    this.knownRunIds.add(appended.value.runId);
    return ok({
      runId: appended.value.runId,
      seq: appended.value.seq,
      type: entry.type,
      at: appended.value.at,
      data: appended.value.data,
    });
  }

  async read(runId: string, afterSeq = 0): Durable<LedgerReadResult> {
    const idCheck = validateRunId(runId);
    if (!idCheck.ok) {
      return err({ kind: "failed", message: idCheck.error.message });
    }
    const raw = await this.durability.journal.read(idCheck.value, afterSeq);
    if (!raw.ok) return raw;
    const decoded = decodeJournalEntries(raw.value);
    if (!decoded.ok) return decoded;
    return ok({ scope: this.scope, runId: idCheck.value, entries: decoded.value });
  }

  async listRuns(query: RunIndexQuery = {}): Durable<readonly RunSummary[]> {
    const ids = new Set<string>(this.knownRunIds);
    if (this.listKnownRunIds) {
      for (const id of await this.listKnownRunIds()) ids.add(id);
    }
    const summaries: RunSummary[] = [];
    for (const runId of ids) {
      const readRes = await this.read(runId);
      if (!readRes.ok) return readRes;
      if (readRes.value.entries.length > 0) {
        summaries.push(summarizeRun(runId, this.scope, readRes.value.entries));
      }
    }
    return ok(filterRunSummaries(summaries, query));
  }
}

function decodeJournalEntries(
  rows: readonly JournalEntry[],
): Result<readonly LedgerEntry[], DurabilityError> {
  const entries: LedgerEntry[] = [];
  for (const row of rows) {
    if (!row.type.startsWith(INDEX_PREFIX)) continue;
    const stripped = row.type.slice(INDEX_PREFIX.length);
    const parsed = parseLedgerRecord({
      runId: row.runId,
      seq: row.seq,
      type: stripped,
      at: row.at,
      data: row.data,
    });
    if (!parsed.ok) return parsed;
    entries.push(parsed.value);
  }
  return ok(entries);
}
