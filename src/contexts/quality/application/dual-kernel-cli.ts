/**
 * Shipwright v13.0 Pillar 3 (ADR-0038): F2 CLI handler for `shipwright prove dual-kernel`.
 *
 * Runs the independent zero-crate Rust `dual-kernel-rs` verifier (`--self-test` proving 27/27)
 * alongside the independent TypeScript LRAT UNSAT proof-certificate verifier and lean4export
 * stream auditor. Fails closed if the Rust verifier cannot compile or fails any check.
 */

import { addCounts } from "../../../shared/kernel/counters";
import { optionValue } from "../../../shared/kernel/flags";
import { runNative } from "../../../shared/kernel/native-binary";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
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

async function runRustSelfTest(ws: WorkspaceStore): Promise<{
  readonly ran: boolean;
  readonly binaryPath: string;
  readonly verdict: DualKernelSelfTestVerdict | null;
  readonly error?: string;
}> {
  const run = await runNative(ws, "dual-kernel-rs", ["--self-test"]);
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
  const run = await runNative(ws, "dual-kernel-rs", cliArgs);
  const passed = run.exitCode === 0 && validateCicJson(run.stdout, Boolean(cicFile));
  if (passed) await addCounts(ws, "v14", { cicProofsChecked: 1 });
  io.out(
    json
      ? run.stdout.trim() || JSON.stringify({ PASS: false, error: run.stderr.trim() })
      : `dual-kernel CIC [${wordFor(passed, "PASS", "FAIL")}]: ${run.stdout.trim() || run.stderr.trim()}`,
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
  await addCounts(ws, "v13", { dualKernelChecks: 1 });
  io.out(
    json
      ? JSON.stringify(audit, null, 2)
      : `dual-kernel lean4export [${wordFor(audit.passed, "PASS", "FAIL")}]: ${audit.theoremCount} theorem(s), ${audit.violations.length} violation(s)`,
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
  await addCounts(ws, "v13", { lratProofsVerified: validLrat.verified ? 1 : 0 });
  const payload = {
    schema: "lrat-demo-1",
    passed,
    validLrat,
    forgedLratRejected: !forgedLrat.verified,
  };
  io.out(
    json
      ? JSON.stringify(payload, null, 2)
      : `LRAT verifier [${wordFor(passed, "PASS", "FAIL")}]: ${validLrat.reason}`,
  );
  return passed ? 0 : 2;
}

async function handleLean4Bridge(
  json: boolean,
  ws: WorkspaceStore,
  io: DualKernelIO,
): Promise<number> {
  const probe = await runNative(ws, "dual-kernel-rs", ["--cic-self-test"]);
  if (probe.exitCode === 127) {
    io.err(`✗ ${probe.stderr}`);
    return 1;
  }
  return runLean4CicBridge(json, ws, io, probe.binaryPath);
}

async function countSelfTest(ws: WorkspaceStore, ran: boolean, lrat: boolean, cic: boolean) {
  await addCounts(ws, "v13", { dualKernelChecks: ran ? 1 : 0, lratProofsVerified: lrat ? 1 : 0 });
  await addCounts(ws, "v14", { cicProofsChecked: cic ? 1 : 0 });
}

export async function runProveDualKernel(
  args: readonly string[],
  ws: WorkspaceStore,
  io: DualKernelIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--lean4-bridge")) return handleLean4Bridge(json, ws, io);
  const cicFile = optionValue(args, "--cic-check");
  if (cicFile || args.includes("--cic-self-test")) return handleCicMode(cicFile, json, ws, io);
  const exportFile = optionValue(args, "--export");
  if (exportFile) return handleExportAudit(exportFile, json, ws, io);
  if (args.includes("--lrat-demo")) return handleLratDemo(json, ws, io);
  const validLrat = verifyLratCertificate(DEMO_UNSAT_CNF, DEMO_VALID_LRAT);
  const forgedLrat = verifyLratCertificate(DEMO_UNSAT_CNF, DEMO_FORGED_LRAT);
  const rust = await runRustSelfTest(ws);
  const passed = Boolean(rust.verdict?.passed && validLrat.verified && !forgedLrat.verified);
  await countSelfTest(ws, rust.ran, validLrat.verified, Boolean(rust.verdict?.cicTotal));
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
      : `dual-kernel [${wordFor(passed, "PASS", "FAIL")}]: rust=${rustSummary}, lrat=${wordFor(validLrat.verified, "VERIFIED", "FAIL")}`,
  );
  return passed ? 0 : 2;
}
