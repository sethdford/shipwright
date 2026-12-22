/**
 * Shipwright v15.0 Pillar 1 (ADR-0040): Closed-Loop Lean 4.37.1 -> `lean4export` v3.0
 * -> Zero-Crate Rust CIC Kernel (`native/dual-kernel-rs --cic-check`) Bridge.
 *
 * Compiles `lean/ShipwrightKernel/CicExportable.lean` under real `lean --trust=0`,
 * extracts its compiled Lean 4 `Environment` AST via `lean/ShipwrightKernel/ExportCic.lean`,
 * audits the stream with our pure-TS auditor, and independently re-typechecks every
 * exported `#DEF`/`#THM` in `dual-kernel-rs --cic-check` (zero hand-crafted fixtures).
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import { auditLeanExportStream } from "../domain/dual-kernel-lean-export";

export interface Lean4CicBridgeIO {
  out(line: string): void;
  err(line: string): void;
}

export interface Lean4CicBridgeReport {
  readonly schema: "lean4-cic-bridge-1";
  readonly passed: boolean;
  readonly leanVersion: string;
  readonly exportedLines: number;
  readonly exportSha256: string;
  readonly declarationsChecked: number;
  readonly theoremsVerified: number;
  readonly tsStreamAuditPassed: boolean;
  readonly violations: readonly string[];
}

async function bumpV15BridgeTelemetry(ws: WorkspaceStore, theorems: number): Promise<void> {
  if (!ws.home || theorems <= 0) return;
  const now = new Date().toISOString();
  const path = `${ws.home}/.shipwright/v15-telemetry.json`;
  const cur = await readTelemetryObj(ws, path);
  const prevB = typeof cur.lean4CicBridgesVerified === "number" ? cur.lean4CicBridgesVerified : 0;
  const prevT =
    typeof cur.lean4CicTheoremsRechecked === "number" ? cur.lean4CicTheoremsRechecked : 0;
  cur.lean4CicBridgesVerified = prevB + 1;
  cur.lean4CicTheoremsRechecked = prevT + theorems;
  cur.lastUpdatedAt = now;
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});

  const v14Path = `${ws.home}/.shipwright/v14-telemetry.json`;
  const v14 = await readTelemetryObj(ws, v14Path);
  v14.cicProofsChecked = (typeof v14.cicProofsChecked === "number" ? v14.cicProofsChecked : 0) + 1;
  v14.lastUpdatedAt = now;
  await ws.writeText(v14Path, `${JSON.stringify(v14, null, 2)}\n`).catch(() => {});
}

async function readTelemetryObj(
  ws: WorkspaceStore,
  path: string,
): Promise<Record<string, unknown>> {
  const raw = await ws.readText(path).catch(() => null);
  if (!raw) return {};
  try {
    const p = JSON.parse(raw) as unknown;
    return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function resolveScratchDir(ws: WorkspaceStore): Promise<{ dir: string; cleanup: boolean }> {
  if (ws.home) {
    const dir = `${ws.home}/.shipwright/lean4-cic-bridge`;
    await ws.run(["mkdir", "-p", `${dir}/ShipwrightKernel`], { timeoutMs: 5_000 });
    return { dir, cleanup: false };
  }
  const mk = await ws.run(["mktemp", "-d"], { timeoutMs: 5_000 });
  const dir = mk.stdout.trim();
  await ws.run(["mkdir", "-p", `${dir}/ShipwrightKernel`], { timeoutMs: 5_000 });
  return { dir, cleanup: true };
}

function parseRustCicCheck(stdout: string): {
  readonly passed: boolean;
  readonly decls: number;
  readonly thms: number;
  readonly violations: readonly string[];
} {
  try {
    const r = JSON.parse(stdout.trim()) as Record<string, unknown>;
    const violations = Array.isArray(r.violations)
      ? r.violations.filter((v): v is string => typeof v === "string")
      : [];
    const decls = typeof r.declarations_checked === "number" ? r.declarations_checked : 0;
    const thms = typeof r.theorems_verified === "number" ? r.theorems_verified : 0;
    return {
      passed: r.PASS === true && thms > 0 && violations.length === 0,
      decls,
      thms,
      violations,
    };
  } catch {
    return { passed: false, decls: 0, thms: 0, violations: ["Invalid dual-kernel-rs JSON output"] };
  }
}

async function computeFileSha256(ws: WorkspaceStore, filePath: string): Promise<string> {
  const res = await ws
    .run(["sha256sum", filePath], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  const tok = res.stdout.trim().split(/\s+/)[0] ?? "";
  return /^[0-9a-f]{64}$/.test(tok) ? tok : "";
}

async function compileAndExportLean(
  ws: WorkspaceStore,
  dir: string,
): Promise<
  { readonly ok: true; readonly wire: string } | { readonly ok: false; readonly err: string }
> {
  const root = ws.packageRoot ?? ws.cwd;
  const olean = `${dir}/ShipwrightKernel/CicExportable.olean`;
  const src = `${root}/lean/ShipwrightKernel/CicExportable.lean`;
  const exporter = `${root}/lean/ShipwrightKernel/ExportCic.lean`;
  const comp = await ws.run(["lean", "--trust=0", "-o", olean, src], {
    cwd: root,
    timeoutMs: 45_000,
  });
  if (comp.exitCode !== 0) {
    return { ok: false, err: `Lean 4 compile failed: ${comp.stderr.trim().slice(0, 200)}` };
  }
  const exp = await ws.run(["env", `LEAN_PATH=${dir}`, "lean", exporter], {
    cwd: root,
    timeoutMs: 45_000,
  });
  if (exp.exitCode !== 0 || !exp.stdout.trim().startsWith("3.0.0")) {
    return { ok: false, err: `Lean 4 AST export failed: ${exp.stderr.trim().slice(0, 200)}` };
  }
  return { ok: true, wire: exp.stdout };
}

async function runBridgePipeline(
  ws: WorkspaceStore,
  dualBin: string,
  dir: string,
  leanVersion: string,
): Promise<Lean4CicBridgeReport> {
  const exported = await compileAndExportLean(ws, dir);
  if (!exported.ok) return failReport(leanVersion, [exported.err]);
  const exportFile = `${dir}/live-lean4.export`;
  await ws.writeText(exportFile, exported.wire);
  const sha = await computeFileSha256(ws, exportFile);
  const tsAudit = auditLeanExportStream(exported.wire);
  const rust = await ws.run([dualBin, "--cic-check", exportFile], { timeoutMs: 15_000 });
  const parsed = parseRustCicCheck(rust.stdout);
  const violations = [
    ...tsAudit.violations,
    ...parsed.violations,
    ...(sha ? [] : ["Failed to compute SHA-256 of exported Lean 4 stream"]),
  ];
  const passed = rust.exitCode === 0 && parsed.passed && tsAudit.passed && Boolean(sha);
  return {
    schema: "lean4-cic-bridge-1",
    passed,
    leanVersion,
    exportedLines: exported.wire.trim().split(/\r?\n/).length,
    exportSha256: sha,
    declarationsChecked: parsed.decls,
    theoremsVerified: parsed.thms,
    tsStreamAuditPassed: tsAudit.passed,
    violations,
  };
}

function failReport(leanVersion: string, violations: readonly string[]): Lean4CicBridgeReport {
  return {
    schema: "lean4-cic-bridge-1",
    passed: false,
    leanVersion,
    exportedLines: 0,
    exportSha256: "",
    declarationsChecked: 0,
    theoremsVerified: 0,
    tsStreamAuditPassed: false,
    violations,
  };
}

export async function runLean4CicBridge(
  json: boolean,
  ws: WorkspaceStore,
  io: Lean4CicBridgeIO,
  dualBin: string,
): Promise<number> {
  const probe = await ws
    .run(["lean", "--version"], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "lean unavailable", timedOut: false }));
  if (probe.exitCode !== 0) {
    const r = failReport("unavailable", ["Lean 4 toolchain not installed on PATH (fail-closed)."]);
    io.out(json ? JSON.stringify(r, null, 2) : `lean4-cic-bridge [FAIL]: ${r.violations[0]}`);
    return 1;
  }
  const leanVersion = probe.stdout.trim().split(/\r?\n/)[0] ?? "lean4";
  const scratch = await resolveScratchDir(ws);
  try {
    const report = await runBridgePipeline(ws, dualBin, scratch.dir, leanVersion);
    if (report.passed) await bumpV15BridgeTelemetry(ws, report.theoremsVerified);
    io.out(
      json
        ? JSON.stringify(report, null, 2)
        : `lean4-cic-bridge [${wordFor(report.passed, "PASS", "FAIL")}]: ${report.theoremsVerified} Lean 4 theorems (${report.exportedLines} wire lines, sha256=${report.exportSha256.slice(0, 12)}) re-verified by Rust CIC`,
    );
    return report.passed ? 0 : 2;
  } finally {
    if (scratch.cleanup)
      await ws.run(["rm", "-rf", scratch.dir], { timeoutMs: 5_000 }).catch(() => {});
  }
}
