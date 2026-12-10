import type { Database } from "bun:sqlite";
import type {
  Durability,
  RunJournal,
  SideEffects,
  Signals,
  WorkQueue,
} from "../../../shared/kernel/durability";
import { SqliteRunJournal } from "./journal";
import { SqliteWorkQueue } from "./queue";
import { MIGRATIONS, openDurabilityDb, SCHEMA_VERSION } from "./schema";
import { SqliteSideEffects } from "./side-effects";
import { SqliteSignals } from "./signals";

export { SCHEMA_VERSION };

export interface SqliteDurabilityOptions {
  /** Clock in epoch milliseconds (defaults to `Date.now`; injectable for deterministic tests). */
  readonly now?: () => number;
  /** Internal seam for migration rollback tests; production callers use the default. */
  readonly migrations?: readonly string[];
}

/**
 * M1 local durability store (ADR-0005): implements `WorkQueue`, `RunJournal`, `Signals` and
 * `SideEffects` on one `bun:sqlite` WAL database so fence checks and writes share a transaction.
 */
export class SqliteDurability implements Durability {
  readonly queue: WorkQueue;
  readonly journal: RunJournal;
  readonly signals: Signals;
  readonly sideEffects: SideEffects;

  private constructor(
    private readonly db: Database,
    now: () => number,
  ) {
    this.queue = new SqliteWorkQueue(db, now);
    this.journal = new SqliteRunJournal(db, now);
    this.signals = new SqliteSignals(db);
    this.sideEffects = new SqliteSideEffects(db, now);
  }

  static open(path: string, options: SqliteDurabilityOptions = {}): SqliteDurability {
    const db = openDurabilityDb(path, options.migrations ?? MIGRATIONS);
    return new SqliteDurability(db, options.now ?? Date.now);
  }

  close(): void {
    this.db.close();
  }

  [Symbol.dispose](): void {
    this.close();
  }
}
