/**
 * Pillar 3a (v12.0, ADR-0037): F2 CLI handler for `shipwright sre causal`.
 */
import {
  type CausalAnomaly,
  type CausalTopologyGraph,
  localizeCausalRootCause,
} from "../domain/causal-graph";

export interface CausalCliIO {
  out(line: string): void;
  err(line: string): void;
}

const DEMO_GRAPH: CausalTopologyGraph = {
  nodes: [
    {
      id: "commit:a91f3c",
      kind: "commit",
      label: "feat(db): remove pool idle release",
      commitSha: "a91f3c",
    },
    {
      id: "mod:pg-pool",
      kind: "ast_module",
      label: "src/adapters/durability/postgres/pool.ts",
      repoPath: "src/adapters/durability/postgres/pool.ts",
    },
    { id: "svc:postgres-pool", kind: "service", label: "postgres-pool" },
    { id: "svc:orders-api", kind: "service", label: "orders-api" },
    { id: "svc:edge-gateway", kind: "service", label: "edge-gateway" },
  ],
  edges: [
    { from: "commit:a91f3c", to: "mod:pg-pool", weight: 1.0, relation: "modifies" },
    { from: "mod:pg-pool", to: "svc:postgres-pool", weight: 0.95, relation: "depends_on" },
    { from: "svc:postgres-pool", to: "svc:orders-api", weight: 0.9, relation: "calls" },
    { from: "svc:orders-api", to: "svc:edge-gateway", weight: 0.85, relation: "calls" },
  ],
};

const DEMO_ANOMALIES: readonly CausalAnomaly[] = [
  { nodeId: "svc:postgres-pool", severity: 0.95, metric: "pool_exhausted_pct=99%" },
  { nodeId: "svc:orders-api", severity: 0.85, metric: "p99_latency_ms=4800" },
  { nodeId: "svc:edge-gateway", severity: 0.7, metric: "http_503_rate=18%" },
];

export function runCausalCli(args: readonly string[], io: CausalCliIO): number {
  const json = args.includes("--json");
  const report = localizeCausalRootCause(DEMO_GRAPH, DEMO_ANOMALIES);
  if (json) {
    io.out(JSON.stringify(report, null, 2));
    return 0;
  }
  const top = report.rootCauses[0];
  const lines = [
    `Causely SCM Diagnosis: ${report.totalAnomalies} anomalies -> root cause '${top?.label ?? "none"}' (score=${top?.causalScore ?? 0}/100, do-intervention drop=${top?.counterfactualDropPct ?? 0}%)`,
    `  Cascading symptoms suppressed (${report.cascadingSymptoms.length}): ${report.cascadingSymptoms.join(", ") || "none"}`,
    `  Estimated LLM investigation token reduction: ${report.estimatedTokenReductionPct}%`,
  ];
  io.out(lines.join("\n"));
  return 0;
}
