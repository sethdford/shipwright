/** Use case for `shipwright prove` — Neuro-Symbolic SMT/Z3 formal proof station (F2). */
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

export interface ProveIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright prove — Neuro-Symbolic SMT/Z3 formal verification station",
  "",
  "USAGE",
  "  shipwright prove --preset <durability-fencing|budget-cap|trust-tier|all> [--out <cert.json>] [--json]",
  "  shipwright prove --file <path.smt2|spec.md|file.ts> [--out <cert.json>] [--json]",
  "",
  "EXIT CODES",
  "  0  All proof obligations mathematically PROVED (unsat)",
  "  2  Mathematical COUNTEREXAMPLE found (sat — exact witness emitted)",
  "  1  Solver unavailable or invalid input",
].join("\n");

function flagValue(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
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

function renderSummary(cert: FormalProofCertificate, json: boolean, io: ProveIO): void {
  if (json) {
    io.out(JSON.stringify(cert, null, 2));
    return;
  }
  io.out(
    `shipwright prove (${cert.solver} ${cert.solverVersion}): ${cert.verdict.toUpperCase()} — ${cert.proved} proved, ${cert.counterexamples} counterexamples, ${cert.unknown} unknown`,
  );
  for (const ob of cert.obligations) {
    const icon = ob.status === "proved" ? "✓" : ob.status === "counterexample" ? "✗" : "?";
    const witness = ob.counterexample ? ` witness=${JSON.stringify(ob.counterexample)}` : "";
    io.out(`  ${icon} [${ob.id}] ${ob.name}: ${ob.status}${witness}`);
  }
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
  renderSummary(cert, args.includes("--json"), io);
  if (cert.verdict === "proved") return 0;
  return cert.verdict === "counterexample" ? 2 : 1;
}
