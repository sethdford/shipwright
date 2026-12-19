/**
 * Application use case for `shipwright prove --synthesize <file.ts>` (F2).
 * Runs live Z3 on AST-synthesized SMT-LIB2 obligations. Reports real counterexamples
 * honestly (exit 2) while running bounded proof-search refinement to synthesize exact
 * missing TypeScript precondition guards.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type FormalObligation,
  type FormalProofVerdict,
  parseZ3Output,
  summarizeCertificate,
} from "../domain/formal-prover";
import {
  type ProofSearchNode,
  refineObligationFromCounterexample,
  type SynthesizedProofReport,
  synthesizeSpecsForSource,
} from "../domain/spec-synth";

async function runSingleSolverStep(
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

/**
 * Evaluates the actual code first (depth 0). If Z3 finds a real counterexample,
 * preserves that truthful failure verdict in the certificate while searching up to
 * 2 refinement steps to synthesize the exact missing guard that makes it provable.
 */
async function evaluateAndRefine(
  initial: FormalObligation,
  ws: WorkspaceStore,
  trace: ProofSearchNode[],
  guards: string[],
): Promise<FormalProofVerdict> {
  const initialVerdict = await runSingleSolverStep(initial, ws);
  if (initialVerdict.status === "proved") {
    trace.push({ obligationId: initial.id, depth: 0, status: "proved" });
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
