import type { DurabilityError, FenceToken } from "../../shared/kernel/durability";
import type { Result } from "../../shared/kernel/result";
import type {
  LedgerEntry,
  LedgerReadResult,
  LedgerScope,
  RunIndexQuery,
  RunSummary,
} from "./domain/ledger";

type Durable<T> = Promise<Result<T, DurabilityError>>;

/**
 * Fenced, append-only Run Ledger port (W2-08, #8596).
 * Every adapter enforces `validateRunId` on `read` and `append` and tags read results with `scope`.
 */
export interface RunLedgerPort {
  readonly scope: LedgerScope;
  append(fence: FenceToken, entry: Omit<LedgerEntry, "seq" | "runId">): Durable<LedgerEntry>;
  read(runId: string, afterSeq?: number): Durable<LedgerReadResult>;
}

/** Read-only index over runs stored in a ledger (W2-08, #8596). Never writes. */
export interface RunIndexPort {
  listRuns(query?: RunIndexQuery): Durable<readonly RunSummary[]>;
}

/** Combined ports injected into ledger use cases and CLI commands. */
export interface LedgerPorts {
  readonly ledger: RunLedgerPort;
  readonly index: RunIndexPort;
  readonly now: () => number;
}
