/**
 * Shipwright v14.0 Pillar 2 (ADR-0039): F2 CLI handler for `shipwright prove lean`.
 *
 * Checks the theorems about the code that production calls (ADR-0046) and four hand-written models,
 * or a user-provided `.lean` file, audits `#print axioms` output (zero `sorryAx`, zero custom
 * axioms), and fails closed if `lean` is unavailable or any theorem fails verification.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import { emitLeanCore, LEAN_CORE_PATH, VERIFIED_CORE_PATH } from "../domain/core-emit";
import {
  auditLeanAxiomOutput,
  type LeanAuditReport,
  validateLeanFileInput,
} from "../domain/lean-prover";

export interface LeanProverIO {
  out(line: string): void;
  err(line: string): void;
}

const KERNEL_MODULES = [
  "Core",
  "CoreTheorems",
  "FenceToken",
  "IfcLattice",
  "DroTailCvar",
  "LratSoundness",
] as const;

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

async function resolveLeanBin(ws: WorkspaceStore): Promise<{
  readonly bin: string;
  readonly version: string;
} | null> {
  const candidates = ["lean", ...(ws.home ? [`${ws.home}/.local/lean4/bin/lean`] : [])];
  for (const bin of candidates) {
    const res = await ws
      .run([bin, "--version"], { timeoutMs: 5_000 })
      .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
    if (res.exitCode === 0 && res.stdout.includes("Lean")) {
      return { bin, version: res.stdout.trim().split("\n")[0] ?? "Lean 4" };
    }
  }
  return null;
}

async function bumpV14LeanTelemetry(ws: WorkspaceStore, theoremsProved: number): Promise<void> {
  if (!ws.home || theoremsProved <= 0) return;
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
  const prevRuns = typeof cur.leanKernelRuns === "number" ? cur.leanKernelRuns : 0;
  const prevThms = typeof cur.leanTheoremsProved === "number" ? cur.leanTheoremsProved : 0;
  cur.leanKernelRuns = prevRuns + 1;
  cur.leanTheoremsProved = Math.max(prevThms, theoremsProved);
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function resolveOleanDir(ws: WorkspaceStore): Promise<string | null> {
  if (ws.home) return `${ws.home}/.shipwright/lean-olean-cache`;
  const tmp = await ws.run(["mktemp", "-d"], { timeoutMs: 5_000 }).catch(() => ({
    exitCode: 1,
    stdout: "",
    stderr: "",
    timedOut: false,
  }));
  return tmp.exitCode === 0 && tmp.stdout.trim() ? tmp.stdout.trim() : null;
}

/** A proof about an older version of the code is not a proof about the code that runs. */
async function staleCore(ws: WorkspaceStore, root: string): Promise<string | null> {
  const source = await ws.readText(`${root}/${VERIFIED_CORE_PATH}`);
  const lean = await ws.readText(`${root}/${LEAN_CORE_PATH}`);
  if (source === null || lean === null) return `Cannot read ${VERIFIED_CORE_PATH} or its Lean file`;
  try {
    return emitLeanCore(source) === lean ? null : `${LEAN_CORE_PATH} does not match the code`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

interface KernelResult {
  readonly audit: LeanAuditReport;
  readonly failedModule?: string;
}

async function compileModules(
  leanBin: string,
  ws: WorkspaceStore,
  root: string,
  oleanBase: string,
): Promise<KernelResult | null> {
  for (const mod of KERNEL_MODULES) {
    const src = `${root}/lean/ShipwrightKernel/${mod}.lean`;
    const out = `${oleanBase}/ShipwrightKernel/${mod}.olean`;
    const compile = await ws.run(["env", `LEAN_PATH=${oleanBase}`, leanBin, "-o", out, src], {
      cwd: root,
      timeoutMs: 45_000,
    });
    const warnSorry = /declaration uses [`']sorry[`']/i.test(
      `${compile.stdout}\n${compile.stderr}`,
    );
    if (compile.exitCode !== 0 || warnSorry) {
      return {
        failedModule: mod,
        audit: auditLeanAxiomOutput(
          compile.stdout,
          compile.exitCode || 1,
          `${mod}: ${compile.stderr || compile.stdout}`,
        ),
      };
    }
  }
  return null;
}

async function compileAndVerifyKernel(leanBin: string, ws: WorkspaceStore): Promise<KernelResult> {
  const oleanBase = await resolveOleanDir(ws);
  if (!oleanBase)
    return { audit: auditLeanAxiomOutput("", 1, "Failed to allocate private olean dir") };
  const root = ws.packageRoot ?? ws.cwd;
  const stale = await staleCore(ws, root);
  if (stale) return { audit: auditLeanAxiomOutput("", 1, stale) };
  const modDir = `${oleanBase}/ShipwrightKernel`;
  await ws.run(["mkdir", "-p", modDir], { timeoutMs: 5_000 });
  const failed = await compileModules(leanBin, ws, root, oleanBase);
  if (failed) return failed;
  const verify = await ws.run(
    [
      "env",
      `LEAN_PATH=${oleanBase}`,
      leanBin,
      "--trust=0",
      `${root}/lean/ShipwrightKernel/VerifyAll.lean`,
    ],
    { cwd: root, timeoutMs: 45_000 },
  );
  return { audit: auditLeanAxiomOutput(verify.stdout, verify.exitCode, verify.stderr) };
}

function emitLeanReport(
  audit: LeanAuditReport,
  leanVersion: string,
  target: string,
  json: boolean,
  io: LeanProverIO,
): number {
  const report = {
    schema: "lean-kernel-report-1",
    passed: audit.passed,
    leanAvailable: true,
    leanVersion,
    target,
    audit,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `prove lean [${wordFor(audit.passed, "PASS", "FAIL")}]: ${audit.theoremsAudited} theorem(s) verified (${audit.constructiveTheorems} constructive, 0 sorryAx) via ${leanVersion}`,
  );
  return audit.passed ? 0 : 2;
}

async function runTargetLeanFile(
  leanBin: string,
  targetFile: string,
  ws: WorkspaceStore,
): Promise<LeanAuditReport> {
  const src = await ws.readText(targetFile);
  if (src === null) return auditLeanAxiomOutput("", 1, `Cannot read Lean file '${targetFile}'`);
  const errs = validateLeanFileInput(targetFile, src);
  if (errs.length > 0) return auditLeanAxiomOutput("", 1, errs.join("; "));
  const res = await ws.run([leanBin, "--trust=0", targetFile], { timeoutMs: 45_000 });
  return auditLeanAxiomOutput(res.stdout, res.exitCode, res.stderr);
}

export async function runProveLean(
  args: readonly string[],
  ws: WorkspaceStore,
  io: LeanProverIO,
): Promise<number> {
  const json = args.includes("--json");
  const targetFile = flagVal(args, "--file");
  const lean = await resolveLeanBin(ws);
  if (!lean) {
    const msg = "Lean 4 binary not found on PATH or ~/.local/lean4/bin/lean (fail-closed).";
    io.out(
      json
        ? JSON.stringify(
            { schema: "lean-kernel-report-1", passed: false, leanAvailable: false, error: msg },
            null,
            2,
          )
        : `✗ ${msg}`,
    );
    return 1;
  }
  const targetLabel = targetFile ?? "lean/ShipwrightKernel/VerifyAll.lean";
  const audit = targetFile
    ? await runTargetLeanFile(lean.bin, targetFile, ws)
    : (await compileAndVerifyKernel(lean.bin, ws)).audit;
  if (audit.passed) await bumpV14LeanTelemetry(ws, audit.theoremsAudited);
  return emitLeanReport(audit, lean.version, targetLabel, json, io);
}
