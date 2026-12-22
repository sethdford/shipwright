/**
 * Application runner for PatchGuard-Lean 10-CVE Z3 verification & SpecGuard Spec-Lock (F2).
 * Executes live Z3 on compiled CVE exploit + benign-preservation obligations and
 * persists telemetry to `~/.shipwright/patchguard-audit.json`.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { parseZ3Output } from "../domain/formal-prover";
import {
  compilePatchGuardObligations,
  type PatchGuardObligation,
  type PatchGuardReport,
  type PatchGuardVerdict,
} from "../domain/patch-guard";
import { auditSpecLock } from "../domain/spec-lock";

export interface PatchGuardIO {
  out(line: string): void;
  err(line: string): void;
}

async function solvePatchGuardObligation(
  ob: PatchGuardObligation,
  ws: WorkspaceStore,
): Promise<PatchGuardVerdict> {
  const [expProc, benProc] = await Promise.all([
    ws.run(["z3", "-smt2", "-in"], { stdin: ob.exploitSmt2, timeoutMs: 15_000 }),
    ws.run(["z3", "-smt2", "-in"], { stdin: ob.benignSmt2, timeoutMs: 15_000 }),
  ]);
  const exp = parseZ3Output(expProc.stdout);
  const benignPreserved = benProc.stdout.trimStart().startsWith("sat");
  if (!benignPreserved) {
    return {
      cveId: ob.cveId,
      title: ob.title,
      status: "regression_blocked",
      benignPreserved: false,
      detail: `${ob.cveId}: over-restrictive guard rejects valid benign inputs`,
    };
  }
  if (exp.status === "proved") {
    return {
      cveId: ob.cveId,
      title: ob.title,
      status: "proved_safe",
      benignPreserved: true,
      detail: `${ob.cveId}: Z3 proved unsat (root-cause closure + benign preservation)`,
    };
  }
  const status = ob.expectedKind === "shallow_bypass" ? "shallow_bypass" : "vulnerable";
  return {
    cveId: ob.cveId,
    title: ob.title,
    status,
    ...(exp.counterexample ? { exploitWitness: exp.counterexample } : {}),
    benignPreserved: true,
    detail: `${ob.summary} (Z3 sat witness found)`,
  };
}

async function persistPatchGuardAudit(ws: WorkspaceStore, report: PatchGuardReport): Promise<void> {
  const path = `${ws.home}/.shipwright/patchguard-audit.json`;
  await ws.writeText(
    path,
    `${JSON.stringify({ updatedAt: new Date().toISOString(), ...report }, null, 2)}\n`,
  );
}

export async function runPatchGuardProof(
  targetPath: string,
  ws: WorkspaceStore,
): Promise<{ readonly report?: PatchGuardReport; readonly error?: string }> {
  const source = await ws.readText(targetPath);
  if (source === null) return { error: `Cannot read source file: ${targetPath}` };
  const ver = await ws.run(["z3", "--version"], { timeoutMs: 5_000 });
  if (ver.exitCode !== 0) return { error: "Z3 SMT solver not installed" };
  const obligations = compilePatchGuardObligations(source);
  const verdicts: PatchGuardVerdict[] = [];
  for (const ob of obligations) verdicts.push(await solvePatchGuardObligation(ob, ws));
  const exploitsFound = verdicts.filter((v) => v.status === "vulnerable").length;
  const shallowBypassesFound = verdicts.filter((v) => v.status === "shallow_bypass").length;
  const provedSafe = verdicts.filter((v) => v.status === "proved_safe").length;
  const report: PatchGuardReport = {
    schema: 1,
    sourcePath: targetPath,
    passed:
      verdicts.length > 0 &&
      exploitsFound === 0 &&
      shallowBypassesFound === 0 &&
      verdicts.every((v) => v.benignPreserved),
    cvesChecked: verdicts.length,
    exploitsFound,
    shallowBypassesFound,
    provedSafe,
    verdicts,
  };
  await persistPatchGuardAudit(ws, report);
  return { report };
}

export async function handleCveProveMode(
  targetPath: string,
  json: boolean,
  ws: WorkspaceStore,
  io: PatchGuardIO,
): Promise<number> {
  const res = await runPatchGuardProof(targetPath, ws);
  if (!res.report) {
    io.err(`✗ ${res.error ?? "PatchGuard CVE verification failed"}`);
    return 1;
  }
  if (json) {
    io.out(JSON.stringify(res.report, null, 2));
  } else if (res.report.cvesChecked === 0) {
    io.out(
      `shipwright prove --cve ${targetPath}: NOT CHECKED (none of the 10 known patterns occurs in this file; other kinds of vulnerability are not covered)`,
    );
  } else {
    const r = res.report;
    io.out(
      `shipwright prove --cve ${r.sourcePath}: ${r.passed ? "10-PATTERN CHECK PASSED" : "VULNERABLE"} (${r.provedSafe}/${r.cvesChecked} proved, ${r.exploitsFound} exploit, ${r.shallowBypassesFound} shallow bypass)`,
    );
  }
  return res.report.passed ? 0 : 2;
}

export async function handleSpecLockMode(
  beforePath: string,
  afterPath: string,
  json: boolean,
  ws: WorkspaceStore,
  io: PatchGuardIO,
): Promise<number> {
  const [before, after] = await Promise.all([ws.readText(beforePath), ws.readText(afterPath)]);
  if (before === null || after === null) {
    io.err(`✗ Cannot read spec-lock files: ${beforePath}, ${afterPath}`);
    return 1;
  }
  const report = auditSpecLock(before, after);
  if (json) {
    io.out(JSON.stringify(report, null, 2));
  } else if (report.contractsChecked === 0) {
    io.out("shipwright prove --spec-lock: NOT CHECKED (the first file states no contract)");
  } else {
    io.out(
      `shipwright prove --spec-lock: ${report.locked ? "LOCKED" : "DRIFT_DETECTED"} (${report.contractsChecked} contract(s), ${report.violations.length} violation(s))`,
    );
  }
  return report.locked && report.contractsChecked > 0 ? 0 : 2;
}
