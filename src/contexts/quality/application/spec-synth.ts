/**
 * Application use case for `shipwright prove --synthesize <file.ts>` (F2).
 * Decomposes TypeScript functions, synthesizes SMT-LIB2 + Rattle contracts,
 * and runs bounded Z3 proof-search tree verification via WorkspaceStore.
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

async function proveWithTreeSearch(
  initial: FormalObligation,
  ws: WorkspaceStore,
  trace: ProofSearchNode[],
): Promise<FormalProofVerdict> {
  let current = initial;
  let lastVerdict = await runSingleSolverStep(current, ws);
  for (let depth = 0; depth < 3; depth++) {
    if (depth > 0) lastVerdict = await runSingleSolverStep(current, ws);
    if (lastVerdict.status === "proved") {
      trace.push({ obligationId: current.id, depth, status: "proved" });
      return lastVerdict;
    }
    const next = lastVerdict.counterexample
      ? refineObligationFromCounterexample(current, lastVerdict.counterexample, depth)
      : null;
    trace.push({
      obligationId: current.id,
      depth,
      status: lastVerdict.status,
      ...(next ? { strengthenedAssumption: next.assumption } : {}),
    });
    if (!next) return lastVerdict;
    current = next.obligation;
  }
  return lastVerdict;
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
  const verdicts: FormalProofVerdict[] = [];
  for (const ob of bundle.obligations) {
    verdicts.push(await proveWithTreeSearch(ob, ws, trace));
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
    },
  };
}
