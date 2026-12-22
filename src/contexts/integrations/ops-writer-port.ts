/**
 * Shipwright v16.0 Pack 1 (ADR-0041): F10-Enforced Ops Writer Port.
 *
 * Every external operations mutation (`scale`, `toggleFlag`, `shiftTraffic`, `rollback`,
 * `ackIncident`) requires a non-optional `FenceToken` and `IdempotencyKey` enforced
 * statically by `tools/arch/f10-fence-check.ts`.
 */
import type { FenceToken, IdempotencyKey } from "../../shared/kernel/durability";
import type { Result } from "../../shared/kernel/result";

export interface OpsMutationRequest {
  readonly kind:
    | "scale_deployment"
    | "toggle_flag"
    | "shift_traffic"
    | "rollback_release"
    | "ack_incident";
  readonly cluster: string;
  readonly namespace: string;
  readonly target: string;
  readonly targetReplicas: number;
  readonly trafficShiftPct: number;
  readonly reason: string;
}

export interface OpsMutationReceipt {
  readonly status: "applied" | "replayed";
  readonly idempotencyKey: string;
  readonly fenceEpoch: number;
  readonly cluster: string;
  readonly namespace: string;
  readonly target: string;
  readonly kind: OpsMutationRequest["kind"];
  readonly appliedAt: string;
}

export interface OpsWriter {
  applyRemediation(
    fence: FenceToken,
    key: IdempotencyKey,
    req: OpsMutationRequest,
  ): Promise<Result<OpsMutationReceipt, string>>;
}
