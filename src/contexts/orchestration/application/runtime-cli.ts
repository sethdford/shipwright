/**
 * Shipwright v17.0 Pillar 3 (ADR-0042): F2 CLI handler for `shipwright runtime`.
 *
 * Runs live zero-crate Rust `runtime-guard-rs` binary attestation & drift detection,
 * verifies Z3 QF_LIA rollback quorum safety on drift, and exercises F10 fenced
 * quarantine/rollback via Durability (`FenceToken` + `IdempotencyKey`).
 */

import { addCounts } from "../../../shared/kernel/counters";
import type { Durability, FenceToken, IdempotencyKey } from "../../../shared/kernel/durability";
import { idempotencyKey } from "../../../shared/kernel/durability";
import { optionValue } from "../../../shared/kernel/flags";
import { runNative } from "../../../shared/kernel/native-binary";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { runZ3, solverAnswer } from "../../../shared/kernel/solver";
import { wordFor } from "../../../shared/kernel/text";
import { evaluateRuntimeDrift, type RuntimeBaseline } from "../domain/runtime-attestation";

export interface RuntimeCliIO {
  out(line: string): void;
  err(line: string): void;
}

async function runZ3Check(ws: WorkspaceStore, smt2: string): Promise<boolean> {
  const r = await runZ3(ws, smt2);
  return solverAnswer(r.stdout) === "unsat";
}

async function verifyFencedQuarantine(durability: Durability, service: string) {
  const runId = `runtime-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const enq = await durability.queue.enqueue({
    pool: "runtime-drift",
    runId,
    dedupeKey: `runtime:quarantine:${service}:${runId}`,
    payload: { service, action: "quarantine_and_rollback" },
  });
  if (!enq.ok) return { applied: false, idempotentReplay: false, staleFenceRejected: false };
  const claimed = await durability.queue.claim("runtime-drift", "runtime-guard", 30_000);
  if (!claimed.ok || !claimed.value) {
    return { applied: false, idempotentReplay: false, staleFenceRejected: false };
  }
  const fence: FenceToken = claimed.value.fence;
  const key: IdempotencyKey = idempotencyKey(runId, "quarantine", service);
  const b1 = await durability.sideEffects.begin(fence, key);
  const f1 = b1.ok
    ? await durability.sideEffects.finish(fence, key, { status: "quarantined" })
    : b1;
  const replay = await durability.sideEffects.begin(fence, key);
  const stale = await durability.sideEffects.begin(
    { workId: fence.workId, epoch: fence.epoch - 1 },
    idempotencyKey(runId, "quarantine-stale", service),
  );
  await durability.queue.complete(fence, "succeeded");
  return {
    applied: Boolean(b1.ok && f1.ok),
    idempotentReplay: Boolean(replay.ok && replay.value.state === "done"),
    staleFenceRejected: !stale.ok && stale.error.kind === "stale_fence",
  };
}

function parseGuardJson(stdout: string, stderr: string): Record<string, unknown> {
  try {
    return JSON.parse(stdout.trim()) as Record<string, unknown>;
  } catch {
    return { PASS: false, error: stderr.trim() || "invalid json" };
  }
}

async function runRuntimeFileWatch(
  args: readonly string[],
  ws: WorkspaceStore,
  json: boolean,
  io: RuntimeCliIO,
): Promise<number> {
  const file = optionValue(args, "--file") ?? "";
  const expected = optionValue(args, "--expected-sha256");
  const cliArgs = expected ? ["--watch", file, "--expected-sha256", expected] : ["--attest", file];
  const run = await runNative(ws, "runtime-guard-rs", cliArgs);
  if (run.exitCode === 127) {
    const error = "runtime-guard-rs unavailable";
    const report = { schema: "runtime-attest-report-1", passed: false, error };
    io.out(json ? JSON.stringify(report) : `runtime [FAIL]: ${error}`);
    return 2;
  }
  const parsed = parseGuardJson(run.stdout, run.stderr);
  const passed = run.exitCode === 0 && parsed.PASS === true;
  if (passed) await addCounts(ws, "v17", { runtimeAttestationsPassed: 1 });
  io.out(
    json
      ? JSON.stringify({ schema: "runtime-attest-report-1", passed, ...parsed }, null, 2)
      : `runtime [${wordFor(passed, "PASS", "FAIL")}]: ${file}`,
  );
  return passed ? 0 : 2;
}

async function runRustGuardSelfTest(ws: WorkspaceStore) {
  const selfRun = await runNative(ws, "runtime-guard-rs", ["--self-test"]);
  let guardSelf: Record<string, unknown> = {};
  try {
    guardSelf = JSON.parse(selfRun.stdout.trim()) as Record<string, unknown>;
  } catch {
    guardSelf = {};
  }
  return {
    rustGuardOk:
      selfRun.exitCode === 0 && guardSelf.PASS === true && guardSelf.tamperDriftDetected === true,
    binHash: typeof guardSelf.binarySha256 === "string" ? guardSelf.binarySha256 : "a".repeat(64),
  };
}

function evaluateRuntimeDemoPosture(binHash: string) {
  const baseline: RuntimeBaseline = {
    service: "checkout-api",
    namespace: "production",
    expectedBinarySha256: binHash,
    expectedConfigSha256: "b".repeat(64),
    expectedSchemaSha256: "c".repeat(64),
    allowedEgressPorts: [443, 5432],
    maxP99LatencyMs: 250,
    totalReplicas: 8,
    minQuorumReplicas: 6,
    maxBlastRadiusPct: 25,
  };
  const cleanCheck = evaluateRuntimeDrift(baseline, {
    observedBinarySha256: binHash,
    observedConfigSha256: "b".repeat(64),
    observedSchemaSha256: "c".repeat(64),
    observedEgressPorts: [443, 5432],
    observedP99LatencyMs: 112,
    affectedReplicas: 0,
  });
  const driftCheck = evaluateRuntimeDrift(baseline, {
    observedBinarySha256: "f".repeat(64),
    observedConfigSha256: "b".repeat(64),
    observedSchemaSha256: "c".repeat(64),
    observedEgressPorts: [443, 4444],
    observedP99LatencyMs: 420,
    affectedReplicas: 1,
  });
  return { baseline, cleanCheck, driftCheck };
}

async function runRuntimeDemo(
  ws: WorkspaceStore,
  durability: Durability,
  json: boolean,
  io: RuntimeCliIO,
): Promise<number> {
  const { rustGuardOk, binHash } = await runRustGuardSelfTest(ws);
  const { baseline, cleanCheck, driftCheck } = evaluateRuntimeDemoPosture(binHash);
  const [z3RollbackSafe, fenced] = await Promise.all([
    runZ3Check(ws, driftCheck.rollbackSmt2),
    verifyFencedQuarantine(durability, baseline.service),
  ]);
  const passed =
    rustGuardOk &&
    cleanCheck.clean &&
    !driftCheck.clean &&
    z3RollbackSafe &&
    fenced.applied &&
    fenced.idempotentReplay &&
    fenced.staleFenceRejected;
  const report = {
    schema: "runtime-attest-report-1",
    passed,
    rustGuardProved: rustGuardOk,
    cleanPostureVerified: cleanCheck.clean,
    driftDetectedCount: driftCheck.drifts.length,
    z3RollbackQuorumProved: z3RollbackSafe,
    fencedQuarantine: fenced,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `runtime [${wordFor(passed, "PASS", "FAIL")}]: rustGuard=${rustGuardOk} driftsCaught=${driftCheck.drifts.length} z3Rollback=${z3RollbackSafe} fenced=${fenced.staleFenceRejected}`,
  );
  return passed ? 0 : 2;
}

export async function runRuntimeCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  durability: Durability,
  io: RuntimeCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out(
      "Usage: shipwright runtime <attest --file target | watch --file target --expected-sha256 hex | demo> [--json]",
    );
    return 0;
  }
  if (args[0] === "watch" && !optionValue(args, "--expected-sha256")) {
    return refuseWithoutInput(args, "runtime", "--file and --expected-sha256", io) ?? 2;
  }
  if (optionValue(args, "--file")) return runRuntimeFileWatch(args, ws, json, io);
  const refused = refuseWithoutInput(args, "runtime", "--file target", io);
  if (refused !== null) return refused;
  return runRuntimeDemo(ws, durability, json, io);
}
