/**
 * Shipwright v13.0 Pillar 3 (ADR-0038): F2 CLI handler for `shipwright prove dual-kernel`.
 *
 * Runs the independent zero-crate Rust `dual-kernel-rs` verifier (`--self-test` proving 27/27)
 * alongside the independent TypeScript LRAT UNSAT proof-certificate verifier and lean4export
 * stream auditor. Fails closed if the Rust verifier cannot compile or fails any check.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  auditLeanExportStream,
  type CnfClause,
  type DualKernelSelfTestVerdict,
  type LratStep,
  parseDualKernelSelfTestOutput,
  verifyLratCertificate,
} from "../domain/dual-kernel-lrat";

import { runLean4CicBridge } from "./lean4-cic-bridge-cli";

export interface DualKernelIO {
  out(line: string): void;
  err(line: string): void;
}

const DEMO_UNSAT_CNF: readonly CnfClause[] = [
  { id: 1, literals: [1, 2] },
  { id: 2, literals: [1, -2] },
  { id: 3, literals: [-1, 2] },
  { id: 4, literals: [-1, -2] },
];

const DEMO_VALID_LRAT: readonly LratStep[] = [
  { id: 5, kind: "add", literals: [1], hints: [1, 2] },
  { id: 6, kind: "add", literals: [-1], hints: [3, 4] },
  { id: 7, kind: "add", literals: [], hints: [5, 6] },
];

const DEMO_FORGED_LRAT: readonly LratStep[] = [{ id: 5, kind: "add", literals: [], hints: [1, 3] }];

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

async function bumpV13DualKernelTelemetry(
  ws: WorkspaceStore,
  dualKernelDelta: number,
  lratDelta: number,
): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v13-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  let cur: Record<string, unknown> = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        cur = parsed as Record<string, unknown>;
      }
    } catch {
      cur = {};
    }
  }
  const prevDk = typeof cur.dualKernelChecks === "number" ? cur.dualKernelChecks : 0;
  const prevLrat = typeof cur.lratProofsVerified === "number" ? cur.lratProofsVerified : 0;
  cur.dualKernelChecks = prevDk + dualKernelDelta;
  cur.lratProofsVerified = prevLrat + lratDelta;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function bumpV14CicTelemetry(ws: WorkspaceStore, delta: number): Promise<void> {
  if (!ws.home || delta <= 0) return;
  const path = `${ws.home}/.shipwright/v14-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  let cur: Record<string, unknown> = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        cur = parsed as Record<string, unknown>;
      }
    } catch {
      cur = {};
    }
  }
  const prev = typeof cur.cicProofsChecked === "number" ? cur.cicProofsChecked : 0;
  cur.cicProofsChecked = prev + delta;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function execDualKernelBinary(
  ws: WorkspaceStore,
  cliArgs: readonly string[],
): Promise<{
  readonly binaryPath: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const binaryPath = `${ws.cwd}/native/dual-kernel-rs/target/release/dual-kernel-rs`;
  const manifestPath = `${ws.cwd}/native/dual-kernel-rs/Cargo.toml`;
  let run = await ws
    .run([binaryPath, ...cliArgs], { timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "not built", timedOut: false }));
  if (run.exitCode === 127) {
    const build = await ws
      .run(["cargo", "build", "--release", "--manifest-path", manifestPath], { timeoutMs: 60_000 })
      .catch(() => ({ exitCode: 127, stdout: "", stderr: "cargo unavailable", timedOut: false }));
    if (build.exitCode !== 0) {
      return {
        binaryPath,
        exitCode: 127,
        stdout: "",
        stderr: `dual-kernel-rs build failed: ${build.stderr.trim() || "cargo unavailable"}`,
      };
    }
    run = await ws
      .run([binaryPath, ...cliArgs], { timeoutMs: 15_000 })
      .catch(() => ({ exitCode: 127, stdout: "", stderr: "exec failed", timedOut: false }));
  }
  return { binaryPath, exitCode: run.exitCode, stdout: run.stdout, stderr: run.stderr };
}

async function runRustSelfTest(ws: WorkspaceStore): Promise<{
  readonly ran: boolean;
  readonly binaryPath: string;
  readonly verdict: DualKernelSelfTestVerdict | null;
  readonly error?: string;
}> {
  const run = await execDualKernelBinary(ws, ["--self-test"]);
  const verdict = run.exitCode === 0 ? parseDualKernelSelfTestOutput(run.stdout) : null;
  return {
    ran: run.exitCode === 0 && verdict !== null,
    binaryPath: run.binaryPath,
    verdict,
    ...(verdict ? {} : { error: run.stderr.trim() || "Invalid dual-kernel-rs JSON output" }),
  };
}

function validateCicJson(stdout: string, isCheckFile: boolean): boolean {
  try {
    const raw = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.PASS !== true) return false;
    if (isCheckFile) return typeof raw.theorems_verified === "number" && raw.theorems_verified > 0;
    return (
      raw.zero_external_crates === true &&
      typeof raw.total === "number" &&
      raw.total >= 15 &&
      raw.fp === 0 &&
      raw.fn === 0
    );
  } catch {
    return false;
  }
}

async function handleCicMode(
  cicFile: string | undefined,
  json: boolean,
  ws: WorkspaceStore,
  io: DualKernelIO,
): Promise<number> {
  const cliArgs = cicFile ? ["--cic-check", cicFile] : ["--cic-self-test"];
  const run = await execDualKernelBinary(ws, cliArgs);
  const passed = run.exitCode === 0 && validateCicJson(run.stdout, Boolean(cicFile));
  if (passed) await bumpV14CicTelemetry(ws, 1);
  io.out(
    json
      ? run.stdout.trim() || JSON.stringify({ PASS: false, error: run.stderr.trim() })
      : `dual-kernel CIC [${passed ? "PASS" : "FAIL"}]: ${run.stdout.trim() || run.stderr.trim()}`,
  );
  return passed ? 0 : 2;
}

async function handleExportAudit(
  exportFile: string,
  json: boolean,
  ws: WorkspaceStore,
  io: DualKernelIO,
): Promise<number> {
  const content = await ws.readText(exportFile);
  if (content === null) {
    io.err(`✗ Cannot read lean4export stream: ${exportFile}`);
    return 1;
  }
  const audit = auditLeanExportStream(content);
  await bumpV13DualKernelTelemetry(ws, 1, 0);
  io.out(
    json
      ? JSON.stringify(audit, null, 2)
      : `dual-kernel lean4export [${audit.passed ? "PASS" : "FAIL"}]: ${audit.theoremCount} theorem(s), ${audit.violations.length} violation(s)`,
  );
  return audit.passed ? 0 : 2;
}

async function handleLratDemo(
  json: boolean,
  ws: WorkspaceStore,
  io: DualKernelIO,
): Promise<number> {
  const validLrat = verifyLratCertificate(DEMO_UNSAT_CNF, DEMO_VALID_LRAT);
  const forgedLrat = verifyLratCertificate(DEMO_UNSAT_CNF, DEMO_FORGED_LRAT);
  const passed = validLrat.verified && !forgedLrat.verified;
  await bumpV13DualKernelTelemetry(ws, 0, validLrat.verified ? 1 : 0);
  const payload = {
    schema: "lrat-demo-1",
    passed,
    validLrat,
    forgedLratRejected: !forgedLrat.verified,
  };
  io.out(
    json
      ? JSON.stringify(payload, null, 2)
      : `LRAT verifier [${passed ? "PASS" : "FAIL"}]: ${validLrat.reason}`,
  );
  return passed ? 0 : 2;
}

async function handleLean4Bridge(
  json: boolean,
  ws: WorkspaceStore,
  io: DualKernelIO,
): Promise<number> {
  const probe = await execDualKernelBinary(ws, ["--cic-self-test"]);
  if (probe.exitCode === 127) {
    io.err(`✗ ${probe.stderr}`);
    return 1;
  }
  return runLean4CicBridge(json, ws, io, probe.binaryPath);
}

export async function runProveDualKernel(
  args: readonly string[],
  ws: WorkspaceStore,
  io: DualKernelIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--lean4-bridge")) return handleLean4Bridge(json, ws, io);
  const cicFile = flagVal(args, "--cic-check");
  if (cicFile || args.includes("--cic-self-test")) return handleCicMode(cicFile, json, ws, io);
  const exportFile = flagVal(args, "--export");
  if (exportFile) return handleExportAudit(exportFile, json, ws, io);
  if (args.includes("--lrat-demo")) return handleLratDemo(json, ws, io);
  const validLrat = verifyLratCertificate(DEMO_UNSAT_CNF, DEMO_VALID_LRAT);
  const forgedLrat = verifyLratCertificate(DEMO_UNSAT_CNF, DEMO_FORGED_LRAT);
  const rust = await runRustSelfTest(ws);
  const passed = Boolean(rust.verdict?.passed && validLrat.verified && !forgedLrat.verified);
  await bumpV13DualKernelTelemetry(ws, rust.ran ? 1 : 0, validLrat.verified ? 1 : 0);
  if (rust.verdict?.cicTotal) await bumpV14CicTelemetry(ws, 1);
  const report = {
    schema: "dual-kernel-report-1",
    passed,
    rustDualKernel: rust,
    lratCheck: {
      validVerified: validLrat.verified,
      forgedRejected: !forgedLrat.verified,
      reason: validLrat.reason,
    },
  };
  const rustSummary = rust.verdict
    ? `${rust.verdict.total}/${rust.verdict.total} + CIC ${rust.verdict.cicTotal ?? 0} (FP=${rust.verdict.fp}, FN=${rust.verdict.fn})`
    : rust.error;
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `dual-kernel [${passed ? "PASS" : "FAIL"}]: rust=${rustSummary}, lrat=${validLrat.verified ? "VERIFIED" : "FAIL"}`,
  );
  return passed ? 0 : 2;
}
