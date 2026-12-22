/**
 * Shipwright v16.0 Pack 1 (ADR-0041): F2 CLI handler for `shipwright ops`.
 *
 * Runs closed-loop AIOps remediation verification: alert -> bounded plan + inverse rollback
 * -> live Z3 QF_LIA blast-radius proof (valid unsat + breach sat) -> F10-fenced SideEffects
 * execution (proving live apply, idempotent replay, and stale-fence fail-closed rejection).
 */
import type { Durability, FenceToken, IdempotencyKey } from "../../../shared/kernel/durability";
import { idempotencyKey } from "../../../shared/kernel/durability";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  compileOpsBlastRadiusSmt,
  DEFAULT_OPS_POLICY,
  type OpsAlertSignal,
  type OpsZ3ProofResult,
  parseZ3OpsVerdict,
  planRemediationFromAlert,
} from "../domain/ops-remediation";

export interface OpsCliIO {
  out(line: string): void;
  err(line: string): void;
}

async function runZ3Check(ws: WorkspaceStore, smt2: string): Promise<OpsZ3ProofResult> {
  const res = await ws
    .run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "z3 unavailable", timedOut: false }));
  return parseZ3OpsVerdict(res.exitCode, res.stdout, res.stderr);
}

async function bumpV16OpsTelemetry(ws: WorkspaceStore): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v16-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  let cur: Record<string, unknown> = {};
  if (raw) {
    try {
      const p = JSON.parse(raw) as unknown;
      if (p && typeof p === "object" && !Array.isArray(p)) cur = p as Record<string, unknown>;
    } catch {
      cur = {};
    }
  }
  cur.opsRemediationsProved =
    (typeof cur.opsRemediationsProved === "number" ? cur.opsRemediationsProved : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function verifyFencedSideEffects(
  durability: Durability,
  service: string,
): Promise<{
  readonly applied: boolean;
  readonly idempotentReplay: boolean;
  readonly staleFenceRejected: boolean;
}> {
  const runId = `ops-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const enq = await durability.queue.enqueue({
    pool: "ops-remediation",
    runId,
    dedupeKey: `ops:${service}:${runId}`,
    payload: { service },
  });
  if (!enq.ok) return { applied: false, idempotentReplay: false, staleFenceRejected: false };
  const claimed = await durability.queue.claim("ops-remediation", "ops-worker", 30_000);
  if (!claimed.ok || !claimed.value) {
    return { applied: false, idempotentReplay: false, staleFenceRejected: false };
  }
  const fence: FenceToken = claimed.value.fence;
  const key: IdempotencyKey = idempotencyKey(runId, "ops", service);
  const b1 = await durability.sideEffects.begin(fence, key);
  const f1 = b1.ok ? await durability.sideEffects.finish(fence, key, { applied: true }) : b1;
  const replay = await durability.sideEffects.begin(fence, key);
  const stale = await durability.sideEffects.begin(
    { workId: fence.workId, epoch: fence.epoch - 1 },
    idempotencyKey(runId, "ops-stale", service),
  );
  await durability.queue.complete(fence, "succeeded");
  return {
    applied: Boolean(b1.ok && f1.ok),
    idempotentReplay: Boolean(replay.ok && replay.value.state === "done"),
    staleFenceRejected: !stale.ok && stale.error.kind === "stale_fence",
  };
}

async function runDemoOpsVerification(ws: WorkspaceStore, durability: Durability) {
  const alert: OpsAlertSignal = {
    service: "checkout-api",
    namespace: "production",
    metric: "p99_latency_ms",
    observed: 1450,
    threshold: 500,
    currentReplicas: 4,
  };
  const plan = planRemediationFromAlert(alert, DEFAULT_OPS_POLICY);
  const safeProof = await runZ3Check(ws, plan.smt2);
  const unsafeSmt = compileOpsBlastRadiusSmt(
    { ...plan.action, targetReplicas: 1, trafficShiftPct: 80, estimatedCostDeltaUsd: 900 },
    DEFAULT_OPS_POLICY,
  );
  const breachProof = await runZ3Check(ws, unsafeSmt);
  const fenced = await verifyFencedSideEffects(durability, alert.service);
  return { plan, safeProof, breachProof, fenced };
}

export async function runOpsCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  durability: Durability,
  io: OpsCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out("Usage: shipwright ops <verify|remediate|demo> [--json]");
    return 0;
  }
  const { plan, safeProof, breachProof, fenced } = await runDemoOpsVerification(ws, durability);
  const passed =
    plan.allowed &&
    safeProof.proved &&
    breachProof.verdict === "COUNTEREXAMPLE_SAT" &&
    fenced.applied &&
    fenced.idempotentReplay &&
    fenced.staleFenceRejected;
  if (passed) await bumpV16OpsTelemetry(ws);
  const report = {
    schema: "ops-remediation-report-1",
    passed,
    action: plan.action,
    rollback: plan.rollback,
    safeProof,
    breachCaught: breachProof.verdict === "COUNTEREXAMPLE_SAT",
    fencedExecution: fenced,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `ops [${passed ? "PASS" : "FAIL"}]: ${plan.action.kind} ${plan.action.namespace}/${plan.action.target} (Z3=${safeProof.verdict}, breachCaught=${report.breachCaught}, fenced=${fenced.staleFenceRejected})`,
  );
  return passed ? 0 : 2;
}
