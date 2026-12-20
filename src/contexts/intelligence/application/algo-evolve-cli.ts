/**
 * Shipwright v9.0 Pillar 6 (`AlphaEvolve` Equivalence-Proved Algorithmic Evolution):
 * F2 application handler for `shipwright model-route evolve (--demo | --file <bench.json>) [--json]`.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type AlgorithmBenchmarkStats,
  type AlgorithmCandidateInput,
  selectBestEquivalentCandidate,
  verifyBehavioralEquivalence,
} from "../domain/algo-evolve";

export interface AlgoEvolveIO {
  out(text: string): void;
  err(text: string): void;
}

async function recordAlphaEvolveTelemetry(
  ws: WorkspaceStore,
  speedupRatio: number | null,
): Promise<void> {
  const path = `${ws.home}/.shipwright/v9-telemetry.json`;
  let prev: Record<string, unknown> = {};
  try {
    const raw = await ws.readText(path);
    if (raw) prev = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    prev = {};
  }
  const next = {
    ...prev,
    alphaEvolveSpeedupRatio: speedupRatio ?? prev.alphaEvolveSpeedupRatio ?? null,
    lastUpdatedAt: new Date().toISOString(),
  };
  await ws.writeText(path, `${JSON.stringify(next, null, 2)}\n`).catch(() => {});
}

function buildDemoInput(): {
  readonly baseline: AlgorithmBenchmarkStats;
  readonly candidates: readonly AlgorithmCandidateInput[];
} {
  const base = (xs: readonly number[]) => [...xs].sort((a, b) => a - b)[xs.length - 1] ?? 0;
  const fastOk = (xs: readonly number[]) => xs.reduce((m, x) => (x > m ? x : m), xs[0] ?? 0);
  const fastBuggy = (xs: readonly number[]) => xs[0] ?? 0;
  const cases = [[], [4], [-3, 9, 2], [100, -1, 50]];
  const okEq = verifyBehavioralEquivalence(base, fastOk, cases);
  const badEq = verifyBehavioralEquivalence(base, fastBuggy, cases);
  return {
    baseline: { latencyMs: 100, memoryKb: 256 },
    candidates: [
      {
        id: "buggy-10x",
        label: "Fast buggy candidate",
        equivalent: badEq.equivalent,
        checkedCases: badEq.checkedCount,
        latencyMs: 10,
        memoryKb: 128,
      },
      {
        id: "linear-max",
        label: "Provably-equivalent O(n) scan",
        equivalent: okEq.equivalent,
        checkedCases: okEq.checkedCount,
        latencyMs: 35,
        memoryKb: 200,
      },
    ],
  };
}

async function loadEvolveInput(
  args: readonly string[],
  ws: WorkspaceStore,
  io: AlgoEvolveIO,
): Promise<{
  readonly baseline: AlgorithmBenchmarkStats;
  readonly candidates: readonly AlgorithmCandidateInput[];
} | null> {
  if (args.includes("--demo")) return buildDemoInput();
  const idx = args.indexOf("--file");
  const file = idx >= 0 ? args[idx + 1] : undefined;
  if (!file) {
    io.err("Usage: shipwright model-route evolve (--demo | --file <bench.json>) [--json]\n");
    return null;
  }
  const raw = await ws.readText(file);
  if (raw === null) {
    io.err(`Benchmark file not found: ${file}\n`);
    return null;
  }
  const parsed = JSON.parse(raw) as {
    baseline?: AlgorithmBenchmarkStats;
    candidates?: AlgorithmCandidateInput[];
  };
  return {
    baseline: parsed.baseline ?? { latencyMs: 100, memoryKb: 256 },
    candidates: Array.isArray(parsed.candidates) ? parsed.candidates : [],
  };
}

/** Runs `shipwright model-route evolve` and updates live v9 telemetry. */
export async function runAlgoEvolveCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: AlgoEvolveIO,
): Promise<number> {
  const loaded = await loadEvolveInput(args, ws, io);
  if (!loaded) return 1;
  const report = selectBestEquivalentCandidate(loaded.candidates, loaded.baseline);
  const winEval = report.evaluations.find((e) => e.id === report.winnerId);
  await recordAlphaEvolveTelemetry(ws, winEval?.speedupRatio ?? null);
  io.out(
    args.includes("--json")
      ? `${JSON.stringify(report, null, 2)}\n`
      : `AlphaEvolve: winner=${report.winnerId ?? "baseline"} speedup=${winEval?.speedupRatio ?? 1}x (eligible=${report.eligibleCount}/${report.evaluatedCount})\n`,
  );
  return 0;
}
