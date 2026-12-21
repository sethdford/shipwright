import { describe, expect, test } from "bun:test";
import { type CausalTopologyGraph, localizeCausalRootCause } from "./causal-graph";

describe("Causely Structural Causal Root-Cause Engine (arXiv:2605.18327)", () => {
  const graph: CausalTopologyGraph = {
    nodes: [
      { id: "c1", kind: "commit", label: "leak db handle", commitSha: "abc123" },
      { id: "m1", kind: "ast_module", label: "src/db/pool.ts", repoPath: "src/db/pool.ts" },
      { id: "s:db", kind: "service", label: "db-service" },
      { id: "s:api", kind: "service", label: "api-service" },
      { id: "s:web", kind: "service", label: "web-frontend" },
    ],
    edges: [
      { from: "c1", to: "m1", weight: 1.0, relation: "modifies" },
      { from: "m1", to: "s:db", weight: 0.95, relation: "depends_on" },
      { from: "s:db", to: "s:api", weight: 0.9, relation: "calls" },
      { from: "s:api", to: "s:web", weight: 0.85, relation: "calls" },
    ],
  };

  test("isolates upstream root-cause commit and suppresses downstream cascading symptoms", () => {
    const report = localizeCausalRootCause(graph, [
      { nodeId: "s:db", severity: 0.95, metric: "conn_pool=100%" },
      { nodeId: "s:api", severity: 0.8, metric: "503_spike" },
      { nodeId: "s:web", severity: 0.6, metric: "timeout_rate" },
    ]);
    expect(report.schema).toBe("causely-1");
    expect(report.rootCauses[0]?.nodeId).toBe("c1");
    expect(report.rootCauses[0]?.commitSha).toBe("abc123");
    expect(report.rootCauses[0]?.explainedAnomalies).toEqual(["s:db", "s:api", "s:web"]);
    expect(report.cascadingSymptoms).toContain("s:api");
    expect(report.cascadingSymptoms).toContain("s:web");
    expect(report.estimatedTokenReductionPct).toBeGreaterThanOrEqual(60);
  });

  test("handles zero anomalies cleanly", () => {
    const report = localizeCausalRootCause(graph, []);
    expect(report.totalAnomalies).toBe(0);
    expect(report.rootCauses).toEqual([]);
    expect(report.cascadingSymptoms).toEqual([]);
  });
});
