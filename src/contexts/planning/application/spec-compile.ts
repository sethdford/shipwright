/**
 * Pillar 1 (v7.0): F2 application use case for `shipwright spec compile|check`.
 * Compiles Markdown/issue requirements into atomic `REQ-*` specs, runs live `z3`
 * satisfiability + unsat-core proof checking, and returns exit 2 on contradictions.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  compileFormalSpec,
  detectStaticContradictions,
  parseZ3SpecOutput,
  type SpecVerificationReport,
} from "../domain/spec-compiler";

import {
  classifySpecDiffVerdict,
  compileSpecDiff,
  parseZ3ImplicationOutput,
  type SpecDiffReport,
} from "../domain/spec-diff";
import { runSpecClarity, runSpecMilestones } from "./spec-clarity";
import { runSpecFaithfulness } from "./spec-faithfulness";
import { runSpecProbe } from "./spec-probe-cli";
import { runSpecRepair } from "./spec-repair-cli";
import { runSpecChallenge, runSpecVir } from "./spec-vir";

export interface SpecCompileIO {
  out(text: string): void;
  err(text: string): void;
}

const HELP_TEXT = [
  "shipwright spec — Intent-to-Formal-Spec Compiler, VIR Multi-Logic Lowering, Z3 Probe & AutoSpec-Fix (v13.0)",
  "",
  "USAGE",
  "  shipwright spec compile --file <spec.md> [--out <spec.json>] [--json]",
  "  shipwright spec check --file <spec.md> [--strict-boundaries] [--json]",
  "  shipwright spec diff --base <old.md> --head <new.md> [--out <diff.json>] [--json]",
  "  shipwright spec faithfulness --file <spec.md> [--cases <cases.json>] [--json]",
  "  shipwright spec clarity --file <issue.md> [--max-entropy 0.45] [--json]",
  "  shipwright spec milestones --file <plan.md> [--json]",
  "  shipwright spec vir --file <spec.md> [--target all|smt2|lean4|ts] [--demo] [--json]",
  "  shipwright spec challenge --spec <spec.md> --diff <patch.diff> [--demo] [--json]",
  "  shipwright spec probe (--file <spec.md> | --demo [--demo-kind nontrivial|vacuous|trivial]) [--json]",
  "  shipwright spec repair (--spec <spec.md> [--diff <patch.diff>] | --demo) [--json]",
  "",
  "EXIT CODES",
  "  0  Specification is consistent, non-weakened, non-trivial, faithful, clear, or repair plan synthesized",
  "  2  Contradiction (Z3 unsat core), VACUOUS/TRIVIAL/REFUTED/NOT_RUN probe, WEAKENED, UNFAITHFUL, or SATISFICING_BLOCKED",
].join("\n");

interface ParsedSpecArgs {
  readonly sub: string;
  readonly file: string;
  readonly baseFile: string;
  readonly headFile: string;
  readonly casesFile: string;
  readonly outPath: string;
  readonly json: boolean;
  readonly strictBoundaries: boolean;
}

function parseSpecArgs(args: readonly string[]): ParsedSpecArgs {
  const sub = args[0] ?? "help";
  let file = "";
  let baseFile = "";
  let headFile = "";
  let casesFile = "";
  let outPath = "";
  let json = false;
  let strictBoundaries = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if ((a === "--file" || a === "-f") && args[i + 1]) file = args[++i] ?? "";
    else if (a === "--base" && args[i + 1]) baseFile = args[++i] ?? "";
    else if (a === "--head" && args[i + 1]) headFile = args[++i] ?? "";
    else if (a === "--cases" && args[i + 1]) casesFile = args[++i] ?? "";
    else if ((a === "--out" || a === "-o") && args[i + 1]) outPath = args[++i] ?? "";
    else if (a === "--json") json = true;
    else if (a === "--strict-boundaries") strictBoundaries = true;
  }
  return { sub, file, baseFile, headFile, casesFile, outPath, json, strictBoundaries };
}

async function runZ3Check(
  ws: WorkspaceStore,
  smt2: string,
  staticContradictions: readonly string[],
): Promise<{
  readonly solver: "z3" | "static-fallback";
  readonly satisfiable: boolean;
  readonly contradictingReqIds: readonly string[];
}> {
  const res = await ws.run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 }).catch(() => ({
    exitCode: 127,
    stdout: "",
    stderr: "z3 unavailable",
    timedOut: false,
  }));
  const first = res.stdout.split(/\r?\n/).find((l) => l.trim() === "sat" || l.trim() === "unsat");
  if (!first) {
    return {
      solver: "static-fallback",
      satisfiable: staticContradictions.length === 0,
      contradictingReqIds: staticContradictions,
    };
  }
  const parsed = parseZ3SpecOutput(res.stdout);
  return { solver: "z3", ...parsed };
}

async function runZ3Implication(
  ws: WorkspaceStore,
  smt2: string | null,
): Promise<{ readonly ran: boolean; readonly sat: boolean; readonly witness?: string }> {
  if (!smt2) return { ran: true, sat: false };
  const res = await ws.run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 }).catch(() => ({
    exitCode: 127,
    stdout: "",
    stderr: "z3 unavailable",
    timedOut: false,
  }));
  return parseZ3ImplicationOutput(res.stdout);
}

function renderHumanReport(report: SpecVerificationReport): string {
  const satisfiable = report.satisfiable
    ? "YES (consistent)"
    : `NO — contradiction in ${report.contradictingReqIds.join(", ")}`;
  const lines = [
    `spec: ${report.source} (digest ${report.specDigest}, solver=${report.solver})`,
    `  requirements: ${report.requirementCount} (${report.constraintCount} formal constraints)`,
    `  satisfiable:  ${satisfiable}`,
  ];
  for (const q of report.missingBoundaryQuestions) lines.push(`  ? ${q}`);
  return `${lines.join("\n")}\n`;
}

function renderHumanDiff(report: SpecDiffReport): string {
  const lines = [
    `spec diff: ${report.baseSource} -> ${report.headSource} (solver=${report.solver})`,
    `  verdict: ${report.verdict} (weakened=${report.weakened}, tightened=${report.tightened})`,
  ];
  if (report.weakeningWitness) lines.push(`  ! weakening witness: ${report.weakeningWitness}`);
  for (const r of report.removedSecurityReqs) lines.push(`  ! removed security req: ${r}`);
  for (const h of report.hazards) lines.push(`  ! hazard (${h.kind}): ${h.detail}`);
  return `${lines.join("\n")}\n`;
}

async function buildSpecDiffReport(
  baseMd: string,
  headMd: string,
  opts: ParsedSpecArgs,
  ws: WorkspaceStore,
): Promise<SpecDiffReport> {
  const compiled = compileSpecDiff(baseMd, headMd, opts.baseFile, opts.headFile);
  const [weak, tight] = await Promise.all([
    runZ3Implication(ws, compiled.weakeningSmt2),
    runZ3Implication(ws, compiled.tighteningSmt2),
  ]);
  const verdict = classifySpecDiffVerdict(
    weak.sat,
    tight.sat,
    compiled.removedSecurityReqs,
    compiled.hazards,
  );
  return {
    schema: 1,
    baseSource: opts.baseFile,
    headSource: opts.headFile,
    solver: weak.ran && tight.ran ? "z3" : "static-fallback",
    verdict,
    weakened: verdict === "WEAKENED",
    tightened: tight.sat,
    ...(weak.witness ? { weakeningWitness: weak.witness } : {}),
    ...(tight.witness ? { tighteningWitness: tight.witness } : {}),
    removedSecurityReqs: compiled.removedSecurityReqs,
    hazards: compiled.hazards,
    baseDigest: compiled.base.specDigest,
    headDigest: compiled.head.specDigest,
  };
}

async function runSpecDiff(
  opts: ParsedSpecArgs,
  ws: WorkspaceStore,
  io: SpecCompileIO,
): Promise<number> {
  if (!opts.baseFile || !opts.headFile) {
    io.err(
      "Usage: shipwright spec diff --base <old.md> --head <new.md> [--out <diff.json>] [--json]\n",
    );
    return 1;
  }
  const [baseMd, headMd] = await Promise.all([
    ws.readText(opts.baseFile),
    ws.readText(opts.headFile),
  ]);
  if (baseMd === null || headMd === null) {
    io.err(`Spec file not found: ${baseMd === null ? opts.baseFile : opts.headFile}\n`);
    return 1;
  }
  const report = await buildSpecDiffReport(baseMd, headMd, opts, ws);
  if (opts.outPath) await ws.writeText(opts.outPath, `${JSON.stringify(report, null, 2)}\n`);
  io.out(opts.json ? `${JSON.stringify(report, null, 2)}\n` : renderHumanDiff(report));
  if (report.verdict === "WEAKENED") return 2;
  // Without a solver, "no weakening found" is not a proof: fail closed rather than pass the diff.
  if (report.solver !== "z3") {
    io.err("spec diff: z3 unavailable; cannot prove the head spec does not weaken the base\n");
    return 3;
  }
  return 0;
}

async function buildSpecReport(
  raw: string,
  file: string,
  ws: WorkspaceStore,
): Promise<SpecVerificationReport> {
  const compiled = compileFormalSpec(raw, file);
  const solved = await runZ3Check(
    ws,
    compiled.smt2,
    detectStaticContradictions(compiled.requirements),
  );
  return {
    schema: 1,
    source: compiled.source,
    specDigest: compiled.specDigest,
    solver: solved.solver,
    satisfiable: solved.satisfiable,
    requirementCount: compiled.requirements.length,
    constraintCount: compiled.requirements.filter((r) => Boolean(r.constraint || r.symbolic))
      .length,
    contradictingReqIds: solved.contradictingReqIds,
    missingBoundaryQuestions: compiled.missingBoundaryQuestions,
    requirements: compiled.requirements,
    smt2: compiled.smt2,
  };
}

export async function runSpecCompile(
  args: readonly string[],
  ws: WorkspaceStore,
  io: SpecCompileIO,
): Promise<number> {
  const opts = parseSpecArgs(args);
  if (opts.sub === "help" || opts.sub === "--help" || opts.sub === "-h") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (opts.sub === "diff") return runSpecDiff(opts, ws, io);
  if (opts.sub === "faithfulness") {
    return runSpecFaithfulness(opts.file, opts.casesFile, opts.outPath, opts.json, ws, io);
  }
  if (opts.sub === "clarity") return runSpecClarity(args, ws, io);
  if (opts.sub === "milestones") return runSpecMilestones(args, ws, io);
  if (opts.sub === "vir") return runSpecVir(args, ws, io);
  if (opts.sub === "challenge") return runSpecChallenge(args, ws, io);
  if (opts.sub === "probe") return runSpecProbe(args, ws, io);
  if (opts.sub === "repair") return runSpecRepair(args, ws, io);
  if ((opts.sub !== "compile" && opts.sub !== "check") || !opts.file) {
    io.err(
      "Usage: shipwright spec <compile|check|diff> --file <path.md> [--out <spec.json>] [--json]\n",
    );
    return 1;
  }
  const raw = await ws.readText(opts.file);
  if (raw === null) {
    io.err(`Spec file not found: ${opts.file}\n`);
    return 1;
  }
  const report = await buildSpecReport(raw, opts.file, ws);
  if (opts.outPath) await ws.writeText(opts.outPath, `${JSON.stringify(report, null, 2)}\n`);
  io.out(opts.json ? `${JSON.stringify(report, null, 2)}\n` : renderHumanReport(report));
  if (!report.satisfiable) return 2;
  return opts.strictBoundaries && report.missingBoundaryQuestions.length > 0 ? 2 : 0;
}
