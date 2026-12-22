/**
 * Shipwright v16.0 Pack 2 (ADR-0041): Concrete F10-Fenced Data Partition Writer Adapter.
 *
 * Enforces hard query-cost ceiling + `SideEffects.begin(fence, key)` -> execute ->
 * `SideEffects.finish(fence, key, result)` for crash-safe exactly-once partition backfills.
 */
import type {
  DataWriter,
  PartitionLoadReceipt,
  PartitionLoadRequest,
} from "../../contexts/integrations";
import type { FenceToken, IdempotencyKey, SideEffects } from "../../shared/kernel/durability";
import { err, ok, type Result } from "../../shared/kernel/result";

export type PartitionExecutor = (req: PartitionLoadRequest) => Promise<Result<number, string>>;

function makePartitionReceipt(
  status: "loaded" | "replayed",
  key: IdempotencyKey,
  fence: FenceToken,
  req: PartitionLoadRequest,
  rowCount: number,
  loadedAt: string,
): PartitionLoadReceipt {
  return {
    status,
    idempotencyKey: key,
    fenceEpoch: fence.epoch,
    dataset: req.dataset,
    table: req.table,
    partitionDt: req.partitionDt,
    rowCount,
    loadedAt,
  };
}

async function runFencedWrite(
  sideEffects: SideEffects,
  fence: FenceToken,
  key: IdempotencyKey,
  req: PartitionLoadRequest,
  execute: PartitionExecutor,
): Promise<Result<PartitionLoadReceipt, string>> {
  if (req.estimatedCostUsd > req.maxCostUsd) {
    return err(
      `Data backfill cost ($${req.estimatedCostUsd}) exceeds partition cap ($${req.maxCostUsd}).`,
    );
  }
  const begun = await sideEffects.begin(fence, key);
  if (!begun.ok) return err(`F10 fence rejected (${begun.error.kind}): ${begun.error.message}`);
  if (begun.value.state === "done") {
    const prev = begun.value.result ?? {};
    const rows = typeof prev.rowCount === "number" ? prev.rowCount : req.rowCount;
    const at = typeof prev.loadedAt === "string" ? prev.loadedAt : new Date().toISOString();
    return ok(makePartitionReceipt("replayed", key, fence, req, rows, at));
  }
  const execRes = await execute(req);
  if (!execRes.ok) return err(execRes.error);
  const receipt = makePartitionReceipt(
    "loaded",
    key,
    fence,
    req,
    execRes.value,
    new Date().toISOString(),
  );
  const finished = await sideEffects.finish(fence, key, { ...receipt });
  return finished.ok
    ? ok(receipt)
    : err(`F10 finish rejected (${finished.error.kind}): ${finished.error.message}`);
}

export class FencedDataWriter implements DataWriter {
  constructor(
    private readonly sideEffects: SideEffects,
    private readonly execute: PartitionExecutor = async (req) => ok(req.rowCount),
  ) {}

  loadPartition(
    fence: FenceToken,
    key: IdempotencyKey,
    req: PartitionLoadRequest,
  ): Promise<Result<PartitionLoadReceipt, string>> {
    return runFencedWrite(this.sideEffects, fence, key, req, this.execute);
  }
}
