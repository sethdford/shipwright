/**
 * Shipwright v16.0 Pack 2 (ADR-0041): F10-Enforced Data Partition Writer Port.
 *
 * Guarantees exactly-once partition backfills `(table, partitionDt)` with hard query-cost
 * caps and static `FenceToken` + `IdempotencyKey` enforcement (`tools/arch/f10-fence-check.ts`).
 */
import type { FenceToken, IdempotencyKey } from "../../shared/kernel/durability";
import type { Result } from "../../shared/kernel/result";

export interface PartitionLoadRequest {
  readonly dataset: string;
  readonly table: string;
  readonly partitionDt: string;
  readonly rowCount: number;
  readonly estimatedCostUsd: number;
  readonly maxCostUsd: number;
}

export interface PartitionLoadReceipt {
  readonly status: "loaded" | "replayed";
  readonly idempotencyKey: string;
  readonly fenceEpoch: number;
  readonly dataset: string;
  readonly table: string;
  readonly partitionDt: string;
  readonly rowCount: number;
  readonly loadedAt: string;
}

export interface DataWriter {
  loadPartition(
    fence: FenceToken,
    key: IdempotencyKey,
    req: PartitionLoadRequest,
  ): Promise<Result<PartitionLoadReceipt, string>>;
}
