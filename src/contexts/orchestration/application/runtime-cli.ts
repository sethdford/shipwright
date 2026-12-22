/**
 * Shipwright v17.0 Pillar 3 (ADR-0042): F2 CLI handler for `shipwright runtime`.
 *
 * Runs live zero-crate Rust `runtime-guard-rs` binary attestation & drift detection,
 * verifies Z3 QF_LIA rollback quorum safety on drift, and exercises F10 fenced
 * quarantine/rollback via Durability (`FenceToken` + `IdempotencyKey`).
 */

import type { Durability, FenceToken, IdempotencyKey } from "../../../shared/kernel/durability";
import { idempotencyKey } from "../../../shared/kernel/durability";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { wordFor } from "../../../shared/kernel/text";
import { evaluateRuntimeDrift, type RuntimeBaseline } from "../domain/runtime-attestation";

export interface RuntimeCliIO {
  out(line: string): void;
  err(line: string): void;
}

async function bumpV17RuntimeTelemetry(ws: WorkspaceStore): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v17-telemetry.json`;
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
  cur.runtimeAttestationsPassed =
    (typeof cur.runtimeAttestationsPassed === "number" ? cur.runtimeAttestationsPassed : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function isExec(ws: WorkspaceStore, p: string): Promise<boolean> {
  const r = await ws
    .run(["test", "-x", p], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  return r.exitCode === 0;
}

async function isLinuxHost(ws: WorkspaceStore): Promise<boolean> {
  const r = await ws
    .run(["uname", "-s"], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  return r.exitCode === 0 && r.stdout.trim() === "Linux";
}

export async function resolveRuntimeGuardBinary(ws: WorkspaceStore): Promise<string | null> {
  const root = ws.packageRoot ?? ws.cwd;
  const prebuilt = `${root}/native/runtime-guard-rs/target/release/runtime-guard-rs`;
  if (await isExec(ws, prebuilt)) return prebuilt;
  const targetDir = ws.home
    ? `${ws.home}/.shipwright/native-target/runtime-guard-rs`
    : `${root}/native/runtime-guard-rs/target`;
  const cached = `${targetDir}/release/runtime-guard-rs`;
  if (ws.home && (await isExec(ws, cached))) return cached;
  const manifest = `${root}/native/runtime-guard-rs/Cargo.toml`;
  const baseArgs = [
    "cargo",
    "build",
    "--release",
    "--manifest-path",
    manifest,
    "--target-dir",
    targetDir,
  ];
  const argv = (await isLinuxHost(ws))
    ? ["env", "RUSTFLAGS=-C relocation-model=pic -C link-arg=-Wl,-z,relro,-z,now", ...baseArgs]
    : baseArgs;
  const build = await ws
    .run(argv, { timeoutMs: 90_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
  return build.exitCode === 0 ? cached : null;
}

async function runZ3Check(ws: WorkspaceStore, smt2: string): Promise<boolean> {
  const r = await ws
    .run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
  return r.stdout.trim().split("\n")[0]?.trim() === "unsat";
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

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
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
  const bin = await resolveRuntimeGuardBinary(ws);
  if (!bin) {
    io.out(
      json
        ? JSON.stringify({
            schema: "runtime-attest-report-1",
            passed: false,
            error: "runtime-guard-rs unavailable",
          })
        : "runtime [FAIL]: runtime-guard-rs unavailable",
    );
    return 2;
  }
  const file = flagVal(args, "--file") ?? "";
  const expected = flagVal(args, "--expected-sha256");
  const cliArgs = expected ? ["--watch", file, "--expected-sha256", expected] : ["--attest", file];
  const run = await ws
    .run([bin, ...cliArgs], { timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 2, stdout: "", stderr: "exec failed", timedOut: false }));
  const parsed = parseGuardJson(run.stdout, run.stderr);
  const passed = run.exitCode === 0 && parsed.PASS === true;
  if (passed) await bumpV17RuntimeTelemetry(ws);
  io.out(
    json
      ? JSON.stringify({ schema: "runtime-attest-report-1", passed, ...parsed }, null, 2)
      : `runtime [${wordFor(passed, "PASS", "FAIL")}]: ${file}`,
  );
  return passed ? 0 : 2;
}

async function runRustGuardSelfTest(ws: WorkspaceStore) {
  const bin = await resolveRuntimeGuardBinary(ws);
  const selfRun = bin
    ? await ws
        .run([bin, "--self-test"], { timeoutMs: 15_000 })
        .catch(() => ({ exitCode: 2, stdout: "", stderr: "exec failed", timedOut: false }))
    : { exitCode: 127, stdout: "", stderr: "cargo unavailable", timedOut: false };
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
  if (args[0] === "watch" && !flagVal(args, "--expected-sha256")) {
    return refuseWithoutInput(args, "runtime", "--file and --expected-sha256", io) ?? 2;
  }
  if (flagVal(args, "--file")) return runRuntimeFileWatch(args, ws, json, io);
  const refused = refuseWithoutInput(args, "runtime", "--file target", io);
  if (refused !== null) return refused;
  return runRuntimeDemo(ws, durability, json, io);
}
