import { describe, expect, test } from "bun:test";
import { buildShipwrightMcpHandlers } from "../cli/commands/mcp-handlers";
import {
  analyzeCausalBlastRadius,
  buildSemanticWorldGraph,
  recommendLiveModelRoute,
} from "../contexts/intelligence";
import {
  applyExecutedScores,
  crossLineageHybridize,
  reactionNormMutate,
  type ScaffoldGenome,
} from "../contexts/learning";

describe("Project Groundtruth Wave 2: Real Intelligence & Closed-Loop Learning", () => {
  test("M20.1: buildSemanticWorldGraph compiles real TS modules (ignoring comments) into M13 blast radius", () => {
    const graph = buildSemanticWorldGraph([
      {
        path: "src/api/orders.ts",
        content: `
          // import { fake } from "./ignored";
          /* @slo checkout-p99 */
          import { saveOrder } from "../db/orders-repo";
          export async function createOrder() { return saveOrder(); }
        `,
        incidentCount: 1,
      },
      {
        path: "src/db/orders-repo.ts",
        content: `
          import { execFileSync } from "node:child_process";
          export function saveOrder() {
            const sql = "INSERT INTO orders VALUES (1)";
            return execFileSync("sqlite3", [sql]);
          }
        `,
      },
      {
        path: "src/api/ignored.ts",
        content: `export const fake = 1;`,
      },
    ]);
    const report = analyzeCausalBlastRadius(graph, "src/api/orders.ts", 5);
    expect(report.downstreamImpacted).toContain("src/db/orders-repo.ts");
    expect(report.downstreamImpacted).toContain("table:orders");
    expect(report.downstreamImpacted).not.toContain("src/api/ignored.ts");
    expect(report.affectedSlos).toContain("slo:checkout-p99");
    expect(report.reachableTaintSinks).toContain("src/db/orders-repo.ts");
    expect(report.riskScore).toBeGreaterThan(50);
  });

  test("M20.2: recommendLiveModelRoute closes loop on durable outcomes + persisted weights + exploration", () => {
    const outcomes = [
      ...Array.from({ length: 60 }, () => ({
        modelAlias: "sonnet",
        merged: true,
        escapedDefect: false,
        costUsd: 0.25,
        durationMs: 1200,
      })),
      ...Array.from({ length: 60 }, (_, i) => ({
        modelAlias: "haiku",
        merged: true,
        escapedDefect: i < 8,
        costUsd: 0.05,
        durationMs: 600,
      })),
      ...Array.from({ length: 5 }, () => ({
        modelAlias: "gemini-2.5-pro",
        merged: true,
        escapedDefect: false,
        costUsd: 0.18,
        durationMs: 900,
      })),
    ];
    const rec = recommendLiveModelRoute(
      outcomes,
      {
        maxEscapeRate: 0.05,
        minRunsForTrust: 30,
        confidenceZ: 1.96,
        fallbackSafeModel: "opus",
      },
      { templateWeights: { standard: 1.2 }, modelPriorBonus: { sonnet: 1.1 } },
    );
    expect(rec.decision.selectedModel).toBe("sonnet");
    expect(rec.explorationArm).toBe("gemini-2.5-pro");
    expect(rec.appliedWeightKeys).toEqual(["sonnet", "standard"]);
  });

  test("M20.3: reactionNormMutate & crossLineageHybridize do not fabricate fitness; applyExecutedScores records real scores", () => {
    const parent: ScaffoldGenome = {
      id: "lin-g1",
      lineageId: "lin",
      generation: 1,
      parentIds: [],
      backboneModel: "sonnet",
      promptDirectives: [],
      routingWeights: { backend: 0.5 },
      verificationFlags: [],
      taskScores: { backend: 80 },
      fitness: 80,
    };
    const donor: ScaffoldGenome = {
      ...parent,
      id: "don-g1",
      lineageId: "don",
      taskScores: { backend: 60 },
      fitness: 60,
    };
    const mutated = reactionNormMutate(parent, [
      {
        taskId: "t1",
        category: "backend",
        failureClass: "spec_drift",
        rootCause: "missing bound",
        costUsd: 0.2,
        backboneModel: "sonnet",
      },
    ]);
    expect(mutated.fitness).toBe(80);
    const hybrid = crossLineageHybridize(parent, donor);
    expect(hybrid.fitness).toBe(70);
    const evaluated = applyExecutedScores(mutated, { backend: 92 });
    expect(evaluated.fitness).toBe(92);
  });

  test("M20.4: MCP shipwright_redteam_scan uses real scanDiffAttackSurface beyond 3 toy regexes", async () => {
    const handlers = buildShipwrightMcpHandlers();
    const scan = handlers.shipwright_redteam_scan;
    expect(scan).toBeDefined();
    const res = (await scan?.({
      diff: `+const q = \`SELECT * FROM users WHERE id = \${userId}\`;\n+execSync("sh -c " + cmd);`,
    })) as { clean: boolean; findings: string[]; candidates: unknown[] };
    expect(res.clean).toBe(false);
    expect(res.candidates.length).toBeGreaterThan(0);
  });
});
