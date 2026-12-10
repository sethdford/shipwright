import type { Database } from "bun:sqlite";
import type {
  DurabilityError,
  FenceToken,
  JournalEntry,
  RunJournal,
} from "../../../shared/kernel/durability";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { requireLiveFence } from "./queue";
import { asDurabilityError, runImmediate } from "./schema";

type R<T> = Promise<Result<T, DurabilityError>>;

interface JournalRow {
  readonly run_id: string;
  readonly seq: number;
  readonly type: string;
  readonly at: string;
  readonly data: string;
}

export class SqliteRunJournal implements RunJournal {
  constructor(
    private readonly db: Database,
    private readonly now: () => number,
  ) {}

  async append(fence: FenceToken, entry: Omit<JournalEntry, "seq" | "runId">): R<JournalEntry> {
    const encoded = JSON.stringify(entry.data);
    return runImmediate(this.db, () => {
      const live = requireLiveFence(this.db, fence, this.now());
      if (!live.ok) return live;
      const runId = live.value.run_id;
      const next =
        this.db
          .query<{ seq: number }, [string]>(
            "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM journal_entries WHERE run_id = ?",
          )
          .get(runId)?.seq ?? 1;
      // Built field by field: the run is always the lease's, never a smuggled runId on `entry`.
      this.db.run(
        "INSERT INTO journal_entries (run_id, seq, type, at, data) VALUES (?, ?, ?, ?, ?)",
        [runId, next, entry.type, entry.at, encoded],
      );
      return ok({ runId, seq: next, type: entry.type, at: entry.at, data: entry.data });
    });
  }

  async read(runId: string, afterSeq = 0): R<readonly JournalEntry[]> {
    try {
      const rows = this.db
        .query<JournalRow, [string, number]>(
          "SELECT run_id, seq, type, at, data FROM journal_entries WHERE run_id = ? AND seq > ? ORDER BY seq ASC",
        )
        .all(runId, afterSeq);
      return ok(
        rows.map((r) => ({
          runId: r.run_id,
          seq: r.seq,
          type: r.type,
          at: r.at,
          data: JSON.parse(r.data) as Readonly<Record<string, unknown>>,
        })),
      );
    } catch (error) {
      return err(asDurabilityError(error));
    }
  }
}
