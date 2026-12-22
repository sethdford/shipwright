/**
 * Shipwright v18.0 Pillar 1 (ADR-0043): F2 runner for `shipwright protocol --inductive`.
 *
 * Proves unbounded safety (∀ t ∈ ℕ) via Z3 k-induction (base case + inductive step)
 * on Shipwright's F10 Lease & Distributed Saga protocols, rejects the unfenced mutant
 * inductively, and compiles/verifies the emitted Lean 4 theorem with `lean` when present.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import {
  BROKEN_UNFENCED_LEASE_PROTOCOL,
  DISTRIBUTED_SAGA_PROTOCOL,
  type ProtocolSpec,
  SHIPWRIGHT_FENCED_LEASE_PROTOCOL,
} from "../domain/protocol-bmc";
import {
  compileKInductionQueries,
  DISTRIBUTED_SAGA_AUX_INVARIANT,
  emitLean4LeaseInductiveTheorem,
  SHIPWRIGHT_LEASE_AUX_INVARIANT,
} from "../domain/protocol-induction";

export interface ProtocolInductiveIO {
  out(line: string): void;
  err(line: string): void;
}

export interface ProtocolInductiveOptions {
  readonly file?: string;
  readonly steps?: number;
  readonly requireLean?: boolean;
}

async function bumpV18InductiveTelemetry(ws: WorkspaceStore): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v18-telemetry.json`;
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
  cur.inductiveProofsPassed =
    (typeof cur.inductiveProofsPassed === "number" ? cur.inductiveProofsPassed : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function runZ3Status(ws: WorkspaceStore, smt2: string): Promise<"unsat" | "sat" | "error"> {
  const r = await ws
    .run(["z3", "-in"], { stdin: smt2, timeoutMs: 20_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
  const first = r.stdout.trim().split("\n")[0]?.trim() ?? "";
  if (first === "unsat" || first === "sat") return first;
  return "error";
}

function randomTag(): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

async function verifyLean4InductiveProof(
  ws: WorkspaceStore,
): Promise<{ readonly available: boolean; readonly proved: boolean; readonly detail: string }> {
  const probe = await ws
    .run(["lean", "--version"], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
  if (probe.exitCode !== 0) {
    return { available: false, proved: false, detail: "lean binary not on PATH" };
  }
  const leanFile = `${ws.home ?? ws.cwd}/.shipwright/v18-lease-${randomTag()}.lean`;
  await ws.writeText(leanFile, emitLean4LeaseInductiveTheorem());
  const run = await ws
    .run(["lean", "--trust=0", "-DwarningAsError=true", leanFile], { timeoutMs: 30_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "lean failed", timedOut: false }));
  await ws.run(["rm", "-f", leanFile], { timeoutMs: 5_000 }).catch(() => {});
  return {
    available: true,
    proved: run.exitCode === 0,
    detail:
      run.exitCode === 0
        ? "Lean 4 (--trust=0 -DwarningAsError=true) verified unbounded_no_split_brain & stale_write_blocked"
        : (run.stderr || run.stdout || "lean check failed").slice(0, 200),
  };
}

function emitInductiveFail(io: ProtocolInductiveIO, json: boolean, error: string): number {
  io.out(
    json
      ? JSON.stringify({ schema: "protocol-inductive-report-1", passed: false, error })
      : `protocol --inductive [FAIL]: ${error}`,
  );
  return 2;
}

type FileSpec = ProtocolSpec & { readonly auxInvariantSmt?: string };

async function loadInductiveSpec(
  file: string,
  ws: WorkspaceStore,
): Promise<
  { readonly ok: true; readonly spec: FileSpec } | { readonly ok: false; readonly err: string }
> {
  const raw = await ws.readText(file).catch(() => null);
  if (!raw) return { ok: false, err: `cannot read ${file}` };
  try {
    return { ok: true, spec: JSON.parse(raw) as FileSpec };
  } catch {
    return { ok: false, err: `invalid JSON in ${file}` };
  }
}

async function runInductiveFile(
  file: string,
  k: number,
  ws: WorkspaceStore,
  json: boolean,
  io: ProtocolInductiveIO,
): Promise<number> {
  const loaded = await loadInductiveSpec(file, ws);
  if (!loaded.ok) return emitInductiveFail(io, json, loaded.err);
  const q = compileKInductionQueries(loaded.spec, loaded.spec.auxInvariantSmt, k);
  if (!q.valid) return emitInductiveFail(io, json, q.errors.join("; "));
  const [nonVac, base, step] = await Promise.all([
    runZ3Status(ws, q.nonVacuitySmt2),
    runZ3Status(ws, q.baseSmt2),
    runZ3Status(ws, q.stepSmt2),
  ]);
  const passed = nonVac === "sat" && base === "unsat" && step === "unsat";
  if (passed) await bumpV18InductiveTelemetry(ws);
  const report = {
    schema: "protocol-inductive-report-1",
    mode: "file-k-induction",
    file,
    k: q.k,
    passed,
    nonVacuityZ3: nonVac,
    baseZ3: base,
    stepZ3: step,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `protocol --inductive [${wordFor(passed, "PASS", "FAIL")}]: ${loaded.spec.name} k=${q.k} nonVac=${nonVac} base=${base} step=${step}`,
  );
  return passed ? 0 : 2;
}

async function runInductiveQueries(ws: WorkspaceStore, k: number) {
  const leaseQ = compileKInductionQueries(
    SHIPWRIGHT_FENCED_LEASE_PROTOCOL,
    SHIPWRIGHT_LEASE_AUX_INVARIANT,
    k,
  );
  const sagaQ = compileKInductionQueries(
    DISTRIBUTED_SAGA_PROTOCOL,
    DISTRIBUTED_SAGA_AUX_INVARIANT,
    k,
  );
  const brokenQ = compileKInductionQueries(
    BROKEN_UNFENCED_LEASE_PROTOCOL,
    SHIPWRIGHT_LEASE_AUX_INVARIANT,
    k,
  );
  const [lNv, lBase, lStep, sNv, sBase, sStep, bStep, leanRes] = await Promise.all([
    runZ3Status(ws, leaseQ.nonVacuitySmt2),
    runZ3Status(ws, leaseQ.baseSmt2),
    runZ3Status(ws, leaseQ.stepSmt2),
    runZ3Status(ws, sagaQ.nonVacuitySmt2),
    runZ3Status(ws, sagaQ.baseSmt2),
    runZ3Status(ws, sagaQ.stepSmt2),
    runZ3Status(ws, brokenQ.stepSmt2),
    verifyLean4InductiveProof(ws),
  ]);
  return {
    leaseUnboundedProved: lNv === "sat" && lBase === "unsat" && lStep === "unsat",
    sagaUnboundedProved: sNv === "sat" && sBase === "unsat" && sStep === "unsat",
    unfencedRejectedInductively: bStep === "sat",
    leanRes,
  };
}

export async function runProtocolInductiveMode(
  ws: WorkspaceStore,
  json: boolean,
  io: ProtocolInductiveIO,
  opts: ProtocolInductiveOptions = {},
): Promise<number> {
  const k = opts.steps ?? 1;
  if (opts.file) return runInductiveFile(opts.file, k, ws, json, io);
  const { leaseUnboundedProved, sagaUnboundedProved, unfencedRejectedInductively, leanRes } =
    await runInductiveQueries(ws, k);
  const leanOk = opts.requireLean ? leanRes.proved : !leanRes.available || leanRes.proved;
  const passed =
    leaseUnboundedProved && sagaUnboundedProved && unfencedRejectedInductively && leanOk;
  if (passed) await bumpV18InductiveTelemetry(ws);
  const report = {
    schema: "protocol-inductive-report-1",
    mode: "unbounded-k-induction",
    k,
    passed,
    leaseUnboundedProved,
    sagaUnboundedProved,
    unfencedRejectedInductively,
    lean4Verified: leanRes.proved,
    lean4Available: leanRes.available,
    lean4Detail: leanRes.detail,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `protocol --inductive [${wordFor(passed, "PASS", "FAIL")}]: lease(∀t)=${leaseUnboundedProved} saga(∀t)=${sagaUnboundedProved} unfencedBlocked=${unfencedRejectedInductively} lean4=${leanRes.proved}`,
  );
  return passed ? 0 : 2;
}
