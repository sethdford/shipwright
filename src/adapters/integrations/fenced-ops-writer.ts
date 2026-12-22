/**
 * Shipwright v16.0 Pack 1 (ADR-0041): Concrete F10-Fenced Operations Writer Adapter.
 *
 * Routes every ops mutation through `SideEffects.begin(fence, key)` -> execute ->
 * `SideEffects.finish(fence, key, result)`. Rejects stale fences fail-closed and replays
 * completed idempotency keys without executing the external ops action twice.
 */
import type {
  OpsMutationReceipt,
  OpsMutationRequest,
  OpsWriter,
} from "../../contexts/integrations";
import type { FenceToken, IdempotencyKey, SideEffects } from "../../shared/kernel/durability";
import { err, ok, type Result } from "../../shared/kernel/result";

export type OpsActionExecutor = (req: OpsMutationRequest) => Promise<Result<string, string>>;

function makeOpsReceipt(
  status: "applied" | "replayed",
  key: IdempotencyKey,
  fence: FenceToken,
  req: OpsMutationRequest,
  appliedAt: string,
): OpsMutationReceipt {
  return {
    status,
    idempotencyKey: key,
    fenceEpoch: fence.epoch,
    cluster: req.cluster,
    namespace: req.namespace,
    target: req.target,
    kind: req.kind,
    appliedAt,
  };
}

async function runFencedWrite(
  sideEffects: SideEffects,
  fence: FenceToken,
  key: IdempotencyKey,
  req: OpsMutationRequest,
  execute: OpsActionExecutor,
): Promise<Result<OpsMutationReceipt, string>> {
  const begun = await sideEffects.begin(fence, key);
  if (!begun.ok) return err(`F10 fence rejected (${begun.error.kind}): ${begun.error.message}`);
  if (begun.value.state === "done") {
    const prev = begun.value.result ?? {};
    const at = typeof prev.appliedAt === "string" ? prev.appliedAt : new Date().toISOString();
    return ok(makeOpsReceipt("replayed", key, fence, req, at));
  }
  const execRes = await execute(req);
  if (!execRes.ok) return err(execRes.error);
  const receipt = makeOpsReceipt("applied", key, fence, req, new Date().toISOString());
  const finished = await sideEffects.finish(fence, key, { ...receipt, detail: execRes.value });
  return finished.ok
    ? ok(receipt)
    : err(`F10 finish rejected (${finished.error.kind}): ${finished.error.message}`);
}

export class FencedOpsWriter implements OpsWriter {
  constructor(
    private readonly sideEffects: SideEffects,
    private readonly execute: OpsActionExecutor = async (req) =>
      ok(`dry-applied ${req.kind} on ${req.namespace}/${req.target}`),
  ) {}

  applyRemediation(
    fence: FenceToken,
    key: IdempotencyKey,
    req: OpsMutationRequest,
  ): Promise<Result<OpsMutationReceipt, string>> {
    return runFencedWrite(this.sideEffects, fence, key, req, this.execute);
  }
}
