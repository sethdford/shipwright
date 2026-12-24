import type {
  Durability,
  DurabilityError,
  RunJournal,
  SideEffects,
  Signals,
  WorkQueue,
} from "../../shared/kernel/durability";
import { err, type Result } from "../../shared/kernel/result";

/** A store that has to be connected first, such as a database server. */
export interface ConnectedStore {
  readonly durability: Durability;
  close(): Promise<void>;
}

type Durable<T> = Promise<Result<T, DurabilityError>>;

/**
 * Connects on first use, so that a command that needs no state needs no server. While the server
 * can't be reached every call fails, and the next call tries to connect again.
 */
export class LazyDurability implements Durability {
  private connecting: Promise<ConnectedStore> | undefined;

  constructor(private readonly connect: () => Promise<ConnectedStore>) {}

  readonly queue: WorkQueue = {
    enqueue: (item) => this.with((d) => d.queue.enqueue(item)),
    claim: (...args) => this.with((d) => d.queue.claim(...args)),
    heartbeat: (...args) => this.with((d) => d.queue.heartbeat(...args)),
    complete: (...args) => this.with((d) => d.queue.complete(...args)),
    outcome: (workId) => this.with((d) => d.queue.outcome(workId)),
  };
  readonly journal: RunJournal = {
    append: (...args) => this.with((d) => d.journal.append(...args)),
    read: (...args) => this.with((d) => d.journal.read(...args)),
  };
  readonly signals: Signals = {
    send: (signal) => this.with((d) => d.signals.send(signal)),
    take: (...args) => this.with((d) => d.signals.take(...args)),
  };
  readonly sideEffects: SideEffects = {
    begin: (...args) => this.with((d) => d.sideEffects.begin(...args)),
    finish: (...args) => this.with((d) => d.sideEffects.finish(...args)),
  };

  private async with<T>(use: (durability: Durability) => Durable<T>): Durable<T> {
    let store: ConnectedStore;
    try {
      this.connecting ??= this.connect();
      store = await this.connecting;
    } catch (error) {
      this.connecting = undefined;
      const message = error instanceof Error ? error.message : String(error);
      return err({ kind: "failed", message: `the shared database is not available: ${message}` });
    }
    return use(store.durability);
  }

  async close(): Promise<void> {
    const store = await this.connecting?.catch(() => undefined);
    await store?.close();
  }
}
