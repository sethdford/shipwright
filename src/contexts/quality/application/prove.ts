/**
 * Use case for `shipwright prove` — Multi-backend Formal Verification Station (F2).
 * Supports Z3 SMT-LIB2 (default cross-platform solver) and Anthropic Rattle/AnTT
 * (optional `--backend rattle` for `.rt` / Bazel verified builds + proof-cheating diff audit).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  compileBuiltinObligations,
  extractObligationsFromText,
  type FormalObligation,
  type FormalProofCertificate,
  type FormalProofVerdict,
  parseZ3Output,
  summarizeCertificate,
} from "../domain/formal-prover";
import {
  auditRattleDiffIntegrity,
  buildRattleCertificate,
  parseRattleContracts,
  parseRattleOutput,
  type RattleCertificate,
  type RattleRunVerdict,
} from "../domain/rattle-prover";
import { handleCveProveMode, handleSpecLockMode } from "./patch-guard";
import { handlePolyglotProveMode, writeFormalCertSarif } from "./polyglot-prove";
import { dispatchProveSubcommand } from "./prove-subcommands";
import { runSynthesizedProof } from "./spec-synth";

export interface ProveIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright prove — Multi-backend Formal Verification Station (Z3 + Rattle + Rust Dual-Kernel + LRAT)",
  "",
  "USAGE",
  "  shipwright prove --preset <durability-fencing|budget-cap|trust-tier|all> [--out <cert.json>] [--sarif <out.sarif>] [--json]",
  "  shipwright prove --file <path.smt2|spec.md|file.ts|lib.rt> [--backend auto|z3|rattle] [--sarif <out.sarif>] [--json]",
  "  shipwright prove --synthesize <source.ts> [--out <cert.json>] [--json]",
  "  shipwright prove --cve <source.ts> [--json]",
  "  shipwright prove --polyglot <file.rs|.c|.sol|.lean|.rt> [--sarif <out.sarif>] [--json]",
  "  shipwright prove --spec-lock <before.ts> <after.ts> [--json]",
  "  shipwright prove --backend rattle --file <lib.rt> [--target //pkg:name] [--audit-diff <patch>] [--contracts-only] [--json]",
  "  shipwright prove dual-kernel [--self-test | --lrat-demo | --export <file>] [--json]",
  "",
  "EXIT CODES",
  "  0  All proof obligations mathematically PROVED (or contracts/audit clean with --contracts-only)",
  "  2  Mathematical COUNTEREXAMPLE, vacuity/spec-drift, CVE exploit, dual-kernel/LRAT failure, or proof-cheating",
  "  1  Solver/toolchain unavailable or invalid input",
].join("\n");

function flagValue(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
}

function resolveBackend(args: readonly string[]): "z3" | "rattle" {
  const explicit = flagValue(args, "--backend")?.toLowerCase();
  if (explicit === "rattle") return "rattle";
  if (explicit === "z3") return "z3";
  const file = flagValue(args, "--file") ?? "";
  if (file.endsWith(".rt") || file.endsWith(".antt") || flagValue(args, "--target")) {
    return "rattle";
  }
  return "z3";
}

function renderRattleSummary(cert: RattleCertificate, json: boolean, io: ProveIO): void {
  if (json) {
    io.out(JSON.stringify(cert, null, 2));
    return;
  }
  io.out(
    `shipwright prove (rattle ${cert.toolchainVersion}): ${cert.status.toUpperCase()} — ${cert.contractCount} contract(s), ${cert.totalFunctions.length} #[total] fn(s), ${cert.openGoals.length} open goal(s), ${cert.cheating.length} cheat finding(s)`,
  );
  for (const note of cert.agentFeedback) io.out(`  ${note}`);
}

async function evaluateRattleToolchain(
  args: readonly string[],
  ws: WorkspaceStore,
): Promise<{ version: string; verdict: RattleRunVerdict }> {
  const target = flagValue(args, "--target");
  if (args.includes("--contracts-only")) {
    return {
      version: "contracts-static",
      verdict: { status: "proved", openGoals: [], errors: [], cheating: [] },
    };
  }
  const cmd = target ? ["bazel", "build", target] : ["rattle", "--version"];
  const probe = await ws.run(target ? ["bazel", "--version"] : ["rattle", "--version"], {
    timeoutMs: 5_000,
  });
  if (probe.exitCode !== 0) {
    return {
      version: "not-installed",
      verdict: { status: "toolchain_unavailable", openGoals: [], errors: [], cheating: [] },
    };
  }
  const run = target ? await ws.run(cmd, { timeoutMs: 120_000 }) : probe;
  return {
    version: probe.stdout.trim().split("\n")[0] ?? "rattle",
    verdict: parseRattleOutput(run.stdout, run.stderr, run.exitCode),
  };
}

async function runRattleProve(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ProveIO,
): Promise<number> {
  const file = flagValue(args, "--file");
  const source = file ? await ws.readText(file) : null;
  if (file && source === null) {
    io.err(`✗ Cannot read Rattle file: ${file}`);
    return 1;
  }
  const parsed = parseRattleContracts(source ?? "", file ?? "target");
  const diffPath = flagValue(args, "--audit-diff");
  const diffText = diffPath ? await ws.readText(diffPath) : null;
  if (diffPath && diffText === null) {
    io.err(`✗ Cannot read diff file: ${diffPath}`);
    return 1;
  }
  const cheating = diffText ? auditRattleDiffIntegrity(diffText) : [];
  const { version, verdict } =
    cheating.length > 0
      ? {
          version: "diff-audit",
          verdict: { status: "cheating_detected" as const, openGoals: [], errors: [], cheating },
        }
      : await evaluateRattleToolchain(args, ws);
  const cert = buildRattleCertificate(parsed, verdict, version);
  const outPath = flagValue(args, "--out");
  if (outPath) await ws.writeText(outPath, `${JSON.stringify(cert, null, 2)}\n`);
  renderRattleSummary(cert, args.includes("--json"), io);
  if (cert.status === "proved") return 0;
  return cert.status === "cheating_detected" || cert.status === "open_goals" ? 2 : 1;
}

async function loadObligations(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ProveIO,
): Promise<FormalObligation[] | null> {
  const file = flagValue(args, "--file");
  if (file) {
    const raw = await ws.readText(file);
    if (raw === null) {
      io.err(`✗ Cannot read file: ${file}`);
      return null;
    }
    const obs = extractObligationsFromText(raw, file);
    if (obs.length === 0) {
      io.err(`✗ No SMT-LIB2 or @smt-invariant obligations found in ${file}`);
      return null;
    }
    return obs;
  }
  const preset = flagValue(args, "--preset") ?? "all";
  const obs = compileBuiltinObligations(preset);
  if (obs.length === 0) {
    io.err(`✗ Unknown preset: ${preset} (use durability-fencing, budget-cap, trust-tier, or all)`);
    return null;
  }
  return obs;
}

async function runObligation(
  ob: FormalObligation,
  ws: WorkspaceStore,
): Promise<FormalProofVerdict> {
  const proc = await ws.run(["z3", "-smt2", "-in"], { stdin: ob.smtLib2, timeoutMs: 15_000 });
  const parsed = parseZ3Output(proc.stdout);
  return {
    id: ob.id,
    name: ob.name,
    category: ob.category,
    status: parsed.status,
    ...(parsed.counterexample ? { counterexample: parsed.counterexample } : {}),
    solverOutput: proc.stdout.trim() || proc.stderr.trim(),
  };
}

function iconFor(ob: FormalProofVerdict) {
  if (ob.status === "proved") return "✓";
  if (ob.status === "counterexample") return "✗";
  return "?";
}

function renderSummary(cert: FormalProofCertificate, json: boolean, io: ProveIO): void {
  if (json) {
    io.out(JSON.stringify(cert, null, 2));
    return;
  }
  io.out(
    `shipwright prove (${cert.solver} ${cert.solverVersion}): ${cert.verdict.toUpperCase()} — ${cert.proved} proved, ${cert.counterexamples} counterexamples, ${cert.unknown} unknown`,
  );
  for (const ob of cert.obligations) {
    const icon = iconFor(ob);
    const witness = ob.counterexample ? ` witness=${JSON.stringify(ob.counterexample)}` : "";
    io.out(`  ${icon} [${ob.id}] ${ob.name}: ${ob.status}${witness}`);
  }
}

async function handleSynthesizeMode(
  target: string,
  args: readonly string[],
  ws: WorkspaceStore,
  io: ProveIO,
): Promise<number> {
  const res = await runSynthesizedProof(target, ws);
  if (!res.report) {
    io.err(`✗ ${res.error ?? "spec synthesis failed"}`);
    return 1;
  }
  const outPath = flagValue(args, "--out");
  if (outPath) await ws.writeText(outPath, `${JSON.stringify(res.report, null, 2)}\n`);
  if (args.includes("--json")) {
    io.out(JSON.stringify(res.report, null, 2));
  } else {
    io.out(
      `shipwright prove --synthesize ${res.report.sourcePath}: ${res.report.certificate.verdict.toUpperCase()} (${res.report.functionsAnalyzed} fn(s), ${res.report.certificate.proved}/${res.report.obligationsGenerated} proved in ${res.report.searchIterations} search step(s))`,
    );
  }
  if (res.report.certificate.verdict === "proved") return 0;
  return res.report.certificate.verdict === "counterexample" ? 2 : 1;
}

async function dispatchProveSpecialMode(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ProveIO,
): Promise<number | null> {
  const synthTarget = flagValue(args, "--synthesize");
  if (synthTarget) return handleSynthesizeMode(synthTarget, args, ws, io);
  const cveTarget = flagValue(args, "--cve");
  if (args.includes("--cve") && (!cveTarget || cveTarget.startsWith("--"))) {
    io.err("✗ prove --cve needs the file to check: shipwright prove --cve <file.ts>");
    return 1;
  }
  if (cveTarget) return handleCveProveMode(cveTarget, args.includes("--json"), ws, io);
  const polyTarget = flagValue(args, "--polyglot");
  if (polyTarget) {
    return handlePolyglotProveMode(
      polyTarget,
      flagValue(args, "--sarif"),
      args.includes("--json"),
      ws,
      io,
    );
  }
  const lockIdx = args.indexOf("--spec-lock");
  if (lockIdx >= 0 && args[lockIdx + 1] && args[lockIdx + 2]) {
    return handleSpecLockMode(
      args[lockIdx + 1] as string,
      args[lockIdx + 2] as string,
      args.includes("--json"),
      ws,
      io,
    );
  }
  if (resolveBackend(args) === "rattle") return runRattleProve(args, ws, io);
  return null;
}

export async function runProve(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ProveIO,
): Promise<number> {
  if (args.includes("--help") || args.includes("-h") || args[0] === "help") {
    io.out(HELP_TEXT);
    return 0;
  }
  const sub = await dispatchProveSubcommand(args, ws, io);
  if (sub !== null) return sub;
  const special = await dispatchProveSpecialMode(args, ws, io);
  if (special !== null) return special;
  const obligations = await loadObligations(args, ws, io);
  if (!obligations) return 1;
  const ver = await ws.run(["z3", "--version"], { timeoutMs: 5_000 });
  if (ver.exitCode !== 0) {
    io.err("✗ Z3 SMT solver not installed (install with: apt-get install z3 or brew install z3)");
    return 1;
  }
  const verdicts: FormalProofVerdict[] = [];
  for (const ob of obligations) verdicts.push(await runObligation(ob, ws));
  const cert = summarizeCertificate("z3", ver.stdout.trim(), verdicts);
  const outPath = flagValue(args, "--out");
  if (outPath) await ws.writeText(outPath, `${JSON.stringify(cert, null, 2)}\n`);
  const sarifPath = flagValue(args, "--sarif");
  if (sarifPath)
    await writeFormalCertSarif(cert, sarifPath, flagValue(args, "--file") ?? "preset", ws);
  renderSummary(cert, args.includes("--json"), io);
  if (cert.verdict === "proved") return 0;
  return cert.verdict === "counterexample" ? 2 : 1;
}
