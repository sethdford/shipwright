/**
 * Pillar 4b (v12.0, ADR-0037): F2 CLI handler for `shipwright route topology`.
 */
import {
  type HomogenizationReport,
  measureAttemptHomogenization,
  selectExecutionTopology,
  type TopologyDecision,
} from "../domain/topology-selector";

export interface TopologyCliIO {
  out(line: string): void;
  err(line: string): void;
}

function flagNum(args: readonly string[], flag: string, fallback: number): number {
  const idx = args.indexOf(flag);
  if (idx < 0 || !args[idx + 1]) return fallback;
  const n = Number(args[idx + 1]);
  return Number.isFinite(n) ? n : fallback;
}

function renderTopologyHuman(
  decision: TopologyDecision,
  homogenization: HomogenizationReport | null,
): string {
  const lines = [
    `Topology: ${decision.topology} (workers=${decision.workers}, difficulty=${decision.difficultyScore}/100) — ${decision.reason}`,
    `  Orthogonal seeds: ${decision.strategySeeds.join(", ")}`,
  ];
  if (homogenization) {
    lines.push(
      `  Anti-Homogenization: ${homogenization.homogenized ? "CLONES_DETECTED" : "DIVERSE"} (maxJaccard=${homogenization.maxSimilarity})`,
      ...homogenization.reseedDirectives.map((d) => `    -> ${d}`),
    );
  }
  return lines.join("\n");
}

export function runTopologyCli(args: readonly string[], io: TopologyCliIO): number {
  const json = args.includes("--json");
  const decision = selectExecutionTopology({
    estimatedFiles: flagNum(args, "--files", 4),
    astCouplingDegree: flagNum(args, "--coupling", 5),
    ambiguityScore: flagNum(args, "--ambiguity", 0.35),
    ledgerPriorPassRate: flagNum(args, "--pass-rate", 0.65),
    budgetUsd: flagNum(args, "--budget", 10),
  });
  const homogenization = args.includes("--demo")
    ? measureAttemptHomogenization([
        {
          attemptId: "a1",
          strategy: "minimal-local-fix",
          diffText: "const x = Math.max(0, v); return x;",
        },
        {
          attemptId: "a2",
          strategy: "minimal-local-fix",
          diffText: "const x = Math.max(0, v); return x;",
        },
        {
          attemptId: "a3",
          strategy: "state-machine-guard",
          diffText: "if (v < 0) throw new RangeError('neg');",
        },
      ])
    : null;
  io.out(
    json
      ? JSON.stringify({ decision, ...(homogenization ? { homogenization } : {}) }, null, 2)
      : renderTopologyHuman(decision, homogenization),
  );
  return 0;
}
