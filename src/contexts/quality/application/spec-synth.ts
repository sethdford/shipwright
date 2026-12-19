/**
 * Application use case for `shipwright prove --synthesize <file.ts>` (F2).
 * Runs live Z3 on AST-synthesized SMT-LIB2 obligations with SpecGuard anti-vacuity
 * verification (preconditions must be satisfiable before accepting `unsat`).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type FormalObligation,
  type FormalProofVerdict,
  parseZ3Output,
  summarizeCertificate,
} from "../domain/formal-prover";
import { buildPreconditionSatCheck } from "../domain/spec-lock";
import {
  type ProofSearchNode,
  refineObligationFromCounterexample,
  type SynthesizedProofReport,
  synthesizeSpecsForSource,
} from "../domain/spec-synth";

async function checkPreconditionVacuity(
  ob: FormalObligation,
  ws: WorkspaceStore,
): Promise<FormalProofVerdict | null> {
  const satCheck = buildPreconditionSatCheck(ob.smtLib2);
  if (!satCheck) return null;
  const proc = await ws.run(["z3", "-smt2", "-in"], { stdin: satCheck, timeoutMs: 15_000 });
  if (proc.stdout.trimStart().startsWith("unsat")) {
    return {
      id: ob.id,
      name: ob.name,
      category: ob.category,
      status: "counterexample",
      counterexample: { vacuity: "unsatisfiable_preconditions" },
      solverOutput: "SpecGuard anti-vacuity: preconditions are unsatisfiable (ex falso trap)",
    };
  }
  return null;
}

async function runSingleSolverStep(
  ob: FormalObligation,
  ws: WorkspaceStore,
): Promise<FormalProofVerdict> {
  const vacuous = await checkPreconditionVacuity(ob, ws);
  if (vacuous) return vacuous;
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

async function evaluateAndRefine(
  initial: FormalObligation,
  ws: WorkspaceStore,
  trace: ProofSearchNode[],
  guards: string[],
): Promise<FormalProofVerdict> {
  const initialVerdict = await runSingleSolverStep(initial, ws);
  if (initialVerdict.status === "proved" || initialVerdict.counterexample?.vacuity) {
    trace.push({ obligationId: initial.id, depth: 0, status: initialVerdict.status });
    return initialVerdict;
  }
  let current = initial;
  let currentVerdict = initialVerdict;
  for (let depth = 0; depth < 2; depth++) {
    const next = currentVerdict.counterexample
      ? refineObligationFromCounterexample(current, currentVerdict.counterexample, depth)
      : null;
    trace.push({
      obligationId: current.id,
      depth,
      status: currentVerdict.status,
      ...(next
        ? { strengthenedAssumption: next.assumption, suggestedTsGuard: next.suggestedTsGuard }
        : {}),
    });
    if (!next) break;
    const refinedVerdict = await runSingleSolverStep(next.obligation, ws);
    if (refinedVerdict.status === "proved") {
      guards.push(`[${initial.id}] ${next.suggestedTsGuard}`);
      trace.push({ obligationId: initial.id, depth: depth + 1, status: "proved" });
      break;
    }
    current = next.obligation;
    currentVerdict = refinedVerdict;
  }
  return initialVerdict;
}

export async function runSynthesizedProof(
  targetPath: string,
  ws: WorkspaceStore,
): Promise<{ readonly report?: SynthesizedProofReport; readonly error?: string }> {
  const source = await ws.readText(targetPath);
  if (source === null) return { error: `Cannot read source file: ${targetPath}` };
  const ver = await ws.run(["z3", "--version"], { timeoutMs: 5_000 });
  if (ver.exitCode !== 0) return { error: "Z3 SMT solver not installed" };
  const bundle = synthesizeSpecsForSource(source, targetPath);
  const trace: ProofSearchNode[] = [];
  const suggestedGuards: string[] = [];
  const verdicts: FormalProofVerdict[] = [];
  for (const ob of bundle.obligations) {
    verdicts.push(await evaluateAndRefine(ob, ws, trace, suggestedGuards));
  }
  const certificate = summarizeCertificate("z3", ver.stdout.trim(), verdicts);
  return {
    report: {
      sourcePath: targetPath,
      functionsAnalyzed: bundle.functions.length,
      obligationsGenerated: bundle.obligations.length,
      searchIterations: trace.length,
      certificate,
      rattleStub: bundle.rattleStub,
      searchTrace: trace,
      suggestedGuards,
    },
  };
}
