import type {
  DurabilityError,
  FenceToken,
  JournalEntry,
  RunJournal,
} from "../../../shared/kernel/durability";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { requireLivePgFence } from "./queue";
import { asPgDurabilityError, type PgClient, runPgTx } from "./schema";

type R<T> = Promise<Result<T, DurabilityError>>;

interface PgJournalRow {
  readonly [key: string]: unknown;
  readonly run_id: string;
  readonly seq: number | string;
  readonly type: string;
  readonly at: string;
  readonly data: string | Readonly<Record<string, unknown>>;
}

function parseData(
  value: string | Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return typeof value === "string"
    ? (JSON.parse(value) as Readonly<Record<string, unknown>>)
    : value;
}

export class PostgresRunJournal implements RunJournal {
  constructor(
    private readonly client: PgClient,
    private readonly now: () => number,
  ) {}

  async append(fence: FenceToken, entry: Omit<JournalEntry, "seq" | "runId">): R<JournalEntry> {
    const data = JSON.stringify(entry.data);
    return runPgTx(this.client, async (tx) => {
      const live = await requireLivePgFence(tx, fence, this.now());
      if (!live.ok) return live;
      const runId = live.value.run_id;
      const maxRows = await tx.query<{ seq: number | string }>(
        "SELECT COALESCE(MAX(seq), 0)::int AS seq FROM journal_entries WHERE run_id = $1",
        [runId],
      );
      const seq = Number(maxRows[0]?.seq ?? 0) + 1;
      await tx.query(
        "INSERT INTO journal_entries (run_id, seq, type, at, data) VALUES ($1, $2, $3, $4, $5::text::jsonb)",
        [runId, seq, entry.type, entry.at, data],
      );
      return ok({ runId, seq, type: entry.type, at: entry.at, data: entry.data });
    });
  }

  async read(runId: string, afterSeq = 0): R<readonly JournalEntry[]> {
    try {
      const rows = await this.client.query<PgJournalRow>(
        `SELECT run_id, seq, type, at, data
         FROM journal_entries
         WHERE run_id = $1 AND seq > $2
         ORDER BY seq ASC`,
        [runId, afterSeq],
      );
      return ok(
        rows.map((r) => ({
          runId: r.run_id,
          seq: Number(r.seq),
          type: r.type,
          at: r.at,
          data: parseData(r.data),
        })),
      );
    } catch (error) {
      return err(asPgDurabilityError(error));
    }
  }
}
