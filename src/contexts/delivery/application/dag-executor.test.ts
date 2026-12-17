import { describe, expect, test } from "bun:test";
import { scheduleTaskDag } from "../domain/task-dag";
import { type DagExecutionPorts, executeTaskDag } from "./dag-executor";

const diffFor = (path: string) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,2 +1,3 @@\n+line\n`;

describe("executeTaskDag", () => {
  test("authors hidden holdouts before builders, runs parallel waves, integrates patches, and verifies holdouts", async () => {
    const events: string[] = [];
    let clock = 1_000;
    const dag = scheduleTaskDag("77", [
      {
        id: "build-api",
        role: "builder",
        title: "API",
        goal: "Build API",
        dependsOn: [],
        ownedPaths: ["src/api"],
        model: "sonnet",
        maxBudgetUsd: 1,
      },
      {
        id: "build-ui",
        role: "builder",
        title: "UI",
        goal: "Build UI",
        dependsOn: [],
        ownedPaths: ["src/ui"],
        model: "sonnet",
        maxBudgetUsd: 1,
      },
      {
        id: "sec-audit",
        role: "security-specialist",
        title: "Audit",
        goal: "Audit",
        dependsOn: ["build-api", "build-ui"],
        ownedPaths: [],
        model: "haiku",
        maxBudgetUsd: 0.5,
        readOnly: true,
      },
    ]);
    if (!dag.ok) throw new Error(dag.error);

    let activeCount = 0;
    let peakConcurrency = 0;
    const appliedNodeIds: string[] = [];

    const ports: DagExecutionPorts = {
      now: () => clock,
      authorHiddenHoldout: async (issueId) => {
        events.push(`holdout:author:${issueId}`);
        return {
          id: `holdout-${issueId}`,
          lockedPaths: ["tests/holdout"],
          specContent: "expect(api()).toBe(200)",
        };
      },
      runWorkerNode: async (node) => {
        activeCount++;
        peakConcurrency = Math.max(peakConcurrency, activeCount);
        events.push(`worker:${node.id}`);
        await Bun.sleep(5);
        clock += 50;
        activeCount--;
        return {
          nodeId: node.id,
          role: node.role,
          ok: true,
          diff: node.readOnly ? "" : diffFor(`${node.ownedPaths[0]}/impl.ts`),
          summary: `${node.id} done`,
          costUsd: 0.25,
          durationMs: 200,
        };
      },
      applyPatches: async (patches) => {
        appliedNodeIds.push(...patches.map((p) => p.nodeId));
        events.push("apply:patches");
        return { ok: true };
      },
      verifyHiddenHoldout: async (spec) => {
        events.push(`holdout:verify:${spec.id}`);
        return { passed: true, totalCases: 3, passedCases: 3, output: "3/3 pass", durationMs: 40 };
      },
    };

    const report = await executeTaskDag(dag.value, ports);
    expect(report.ok).toBe(true);
    expect(peakConcurrency).toBe(2);
    expect(events[0]).toBe("holdout:author:77");
    expect(events[events.length - 1]).toBe("holdout:verify:holdout-77");
    expect(appliedNodeIds).toEqual(["build-api", "build-ui"]);
    expect(report.totalCostUsd).toBe(0.75);
    expect(report.speedupRatio).toBeGreaterThan(1);
    expect(report.holdout?.passedCases).toBe(3);
  });

  test("fails closed when a builder tampers with a hidden holdout test file", async () => {
    const dag = scheduleTaskDag("88", [
      {
        id: "rogue",
        role: "builder",
        title: "Rogue",
        goal: "Touch holdout",
        dependsOn: [],
        ownedPaths: ["tests"],
        model: "sonnet",
        maxBudgetUsd: 1,
      },
    ]);
    if (!dag.ok) throw new Error(dag.error);

    let applied = false;
    const report = await executeTaskDag(dag.value, {
      now: () => 1_000,
      authorHiddenHoldout: async () => ({
        id: "h88",
        lockedPaths: ["tests/holdout"],
        specContent: "strict spec",
      }),
      runWorkerNode: async (node) => ({
        nodeId: node.id,
        role: node.role,
        ok: true,
        diff: diffFor("tests/holdout/locked.test.ts"),
        summary: "tampered",
        costUsd: 0.1,
        durationMs: 10,
      }),
      applyPatches: async () => {
        applied = true;
        return { ok: true };
      },
      verifyHiddenHoldout: async () => ({
        passed: true,
        totalCases: 1,
        passedCases: 1,
        output: "",
        durationMs: 1,
      }),
    });

    expect(report.ok).toBe(false);
    expect(applied).toBe(false);
    expect(report.integration.escapes[0]?.reason).toBe("holdout_tampered");
  });
});
