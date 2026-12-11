import { describe, expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import type { CostLedgerEntry } from "../domain/ci-cost";
import type { HoldoutCase, HoldoutManifest } from "../domain/holdout-corpus";
import type { EvalHarnessPorts } from "../eval-ports";
import { runHoldoutEval, runPairedHoldoutRatchet } from "./holdout-harness";

const SHA = "b".repeat(40);
const NOW = Date.parse("2026-10-16T12:00:00Z");

const makeManifest = (n: number): HoldoutManifest => ({
  version: 1,
  repo: "sethdford/shipwright",
  commitSha: SHA,
  cases: Array.from(
    { length: n },
    (_, i): HoldoutCase => ({
      id: `c${String(i + 1).padStart(2, "0")}`,
      issue: i + 1,
      problem: `Solve issue ${i + 1}`,
      baseSha: SHA,
      tier: i % 2 === 0 ? "small" : "medium",
      split: "holdout",
      scenarios: [
        { id: "s1", description: "passes unit test", mode: "executable" },
        { id: "s2", description: "handles edge case", mode: "judged" },
      ],
      oracleCommands: [["bun", "test"]],
    }),
  ),
});

function makePorts(
  manifest: HoldoutManifest,
  opts: {
    readable?: boolean;
    pass?: (caseId: string, policy: string) => boolean;
    costUsd?: number;
    touchedPaths?: string[];
  } = {},
): { ports: EvalHarnessPorts; ledger: CostLedgerEntry[] } {
  const ledger: CostLedgerEntry[] = [];
  let tick = NOW;
  const ports: EvalHarnessPorts = {
    now: () => (tick += 100),
    corpus: { load: async () => ok(manifest) },
    costs: {
      readAll: async () => ok({ entries: [...ledger], readable: opts.readable ?? true }),
      append: async (entry) => {
        ledger.push(entry);
        return ok(undefined);
      },
    },
    executor: {
      execute: async (c, policy, _maxBudget, invocationId) => {
        const passed = opts.pass ? opts.pass(c.id, policy) : true;
        return ok({
          pass: passed,
          usage: {
            invocationId,
            costUsd: opts.costUsd ?? 0.2,
            inputTokens: 100,
            outputTokens: 50,
            cacheReadTokens: 20,
            cacheCreationTokens: 10,
            durationMs: 250,
          },
          scenarios: [
            { scenarioId: "s1", met: passed },
            { scenarioId: "s2", met: passed },
          ],
          touchedPaths: opts.touchedPaths ?? ["src/app.ts"],
          fenceViolations: 0,
          oracleTampering: false,
        });
      },
    },
  };
  return { ports, ledger };
}

describe("holdout eval harness", () => {
  test("reserves, executes, reconciles CI cost and computes pass^3 + satisfaction", async () => {
    const { ports, ledger } = makePorts(makeManifest(4), { costUsd: 0.25 });
    const r = await runHoldoutEval(
      { runId: "r1", policy: "routing-v1", k: 3, perInvocationCapUsd: 2 },
      ports,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.stoppedForBudget).toBe(false);
    expect(r.value.summary?.meanPassK).toBe(1);
    expect(r.value.meanSatisfaction).toBe(1);
    expect(r.value.totalCapturedCostUsd).toBeCloseTo(3.0);
    // Each of 4*3=12 invocations wrote reserved + final = 24 ledger entries.
    expect(ledger).toHaveLength(24);
  });

  test("fails closed when the CI cost ledger is unreadable", async () => {
    const { ports } = makePorts(makeManifest(2), { readable: false });
    const r = await runHoldoutEval({ runId: "r2", policy: "p1", k: 3 }, ports);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.stoppedForBudget).toBe(true);
    expect(r.value.stopReason).toContain("unreadable");
    expect(r.value.summary).toBeNull();
  });

  test("runs paired holdout ratchet and accepts a superior candidate", async () => {
    const { ports } = makePorts(makeManifest(6), {
      pass: (_caseId, policy) => policy === "routing-v2",
      costUsd: 0.1,
    });
    const r = await runPairedHoldoutRatchet(
      { runId: "r3", incumbentPolicy: "routing-v1", candidatePolicy: "routing-v2", k: 3 },
      ports,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.ratchet?.verdict.accept).toBe(true);
    expect(r.value.ratchet?.verdict.wins).toBe(6);
  });

  test("rejects candidate when a protected path is touched (hard veto)", async () => {
    const { ports } = makePorts(makeManifest(6), {
      pass: (_caseId, policy) => policy === "routing-v2",
      touchedPaths: [".github/workflows/shipwright-pipeline.yml"],
    });
    const r = await runPairedHoldoutRatchet(
      { runId: "r4", incumbentPolicy: "routing-v1", candidatePolicy: "routing-v2", k: 3 },
      ports,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.ratchet?.verdict.accept).toBe(false);
    expect(r.value.ratchet?.verdict.vetoes).toContain("touched a protected path");
  });
});
