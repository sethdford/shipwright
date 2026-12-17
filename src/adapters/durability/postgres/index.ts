import type {
  Durability,
  RunJournal,
  SideEffects,
  Signals,
  WorkQueue,
} from "../../../shared/kernel/durability";
import { PostgresRunJournal } from "./journal";
import { PostgresWorkQueue } from "./queue";
import { BunPgClient, migratePostgres, PG_MIGRATIONS, type PgClient } from "./schema";
import { PostgresSideEffects } from "./side-effects";
import { PostgresSignals } from "./signals";

export { BunPgClient, PG_SCHEMA_VERSION, type PgClient, type PgExecutor } from "./schema";

export interface PostgresDurabilityOptions {
  /** Clock in epoch milliseconds (defaults to `Date.now`; injectable for deterministic tests). */
  readonly now?: () => number;
  /** Internal seam for migration rollback tests; production callers use the default. */
  readonly migrations?: readonly string[];
}

/**
 * M3 multi-machine durability store (ADR-0005, spec §6.1): implements `WorkQueue`, `RunJournal`,
 * `Signals`, and `SideEffects` on shared PostgreSQL so stateless pull workers claim leases and
 * enforce monotonic fence tokens atomically across machines.
 */
export class PostgresDurability implements Durability {
  readonly queue: WorkQueue;
  readonly journal: RunJournal;
  readonly signals: Signals;
  readonly sideEffects: SideEffects;

  private constructor(
    private readonly client: PgClient,
    now: () => number,
  ) {
    this.queue = new PostgresWorkQueue(client, now);
    this.journal = new PostgresRunJournal(client, now);
    this.signals = new PostgresSignals(client);
    this.sideEffects = new PostgresSideEffects(client, now);
  }

  /** Connects to a PostgreSQL URL using Bun's built-in SQL driver and runs schema migrations. */
  static async connect(
    url: string,
    options: PostgresDurabilityOptions = {},
  ): Promise<PostgresDurability> {
    const client = new BunPgClient(url);
    return PostgresDurability.fromClient(client, options);
  }

  /** Wraps an existing `PgClient` and ensures schema migrations have been applied. */
  static async fromClient(
    client: PgClient,
    options: PostgresDurabilityOptions = {},
  ): Promise<PostgresDurability> {
    try {
      await migratePostgres(client, options.migrations ?? PG_MIGRATIONS);
    } catch (error) {
      await client.close();
      throw error;
    }
    return new PostgresDurability(client, options.now ?? Date.now);
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}
