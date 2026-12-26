import { describe, expect, test } from "bun:test";
import type { RunStatus, RunSummary } from "../../../shared/kernel/run-summary";
import type { CostRecord } from "./cost";
import { learningJson, renderLearningLines, summarizeLearning } from "./learning-summary";

const NOW = Date.parse("2026-06-30T12:00:00Z");
const DAY = 86_400_000;

function run(atMs: number, status: RunStatus, i: number): RunSummary {
  const iso = new Date(atMs).toISOString();
  return {
    id: `r${i}`,
    status,
    merged: false,
    stages: [],
    selfHealCycles: 0,
    startedAt: iso,
    lastTs: iso,
    durationS: 60,
    costUsd: 0,
  };
}

function cost(atMs: number, costUsd: number): CostRecord {
  return {
    inputTokens: 1,
    outputTokens: 1,
    model: "m",
    stage: "build",
    issue: "1",
    costUsd,
    costSource: "reported",
    ts: new Date(atMs).toISOString(),
    tsEpoch: Math.floor(atMs / 1000),
  };
}

type Spec = [number, RunStatus]; // ms before NOW, status
function build(specs: Spec[], costs: [number, number][]) {
  const runs = specs
    .map(([ago, st], i) => run(NOW - ago, st, i))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const entries = costs.map(([ago, usd]) => cost(NOW - ago, usd));
  const l = summarizeLearning(runs, entries, NOW);
  type WindowJson = { runs: number; success_rate: number | null; cost_per_run_usd: number | null };
  type ImpJson = {
    recent: WindowJson;
    prior: WindowJson;
    change: { success_rate: number | null; cost_per_run_usd: number | null } | null;
  };
  const json = learningJson(l) as { improvement: ImpJson };
  return { json: json.improvement, text: renderLearningLines(l).join("\n") };
}

describe("improvement: last 7 days vs the 30 days before", () => {
  test("AC-1: boundary runs and cost entries land in the documented window", () => {
    const { json } = build(
      [
        [7 * DAY, "success"], // recent (inclusive start)
        [7 * DAY + 1000, "failure"], // prior
        [37 * DAY, "success"], // prior (inclusive start)
        [37 * DAY + 1000, "failure"], // outside
        [0, "failure"], // at now: outside
      ],
      [
        [7 * DAY, 2],
        [7 * DAY + 1000, 3],
        [37 * DAY, 1],
        [37 * DAY + 1000, 100],
      ],
    );
    expect(json.recent.runs).toBe(1);
    expect(json.recent.success_rate).toBeCloseTo(1, 4);
    expect(json.recent.cost_per_run_usd).toBeCloseTo(2, 4);
    expect(json.prior.runs).toBe(2);
    expect(json.prior.success_rate).toBeCloseTo(0.5, 4);
    expect(json.prior.cost_per_run_usd).toBeCloseTo(2, 4);
  });

  test("AC-2 and AC-4: both windows populated, text and JSON agree", () => {
    const { json, text } = build(
      [
        [1 * DAY, "success"],
        [2 * DAY, "success"],
        [3 * DAY, "success"],
        [4 * DAY, "success"],
        [5 * DAY, "failure"],
        [6 * DAY, "running"], // unfinished: not counted
        [10 * DAY, "success"],
        [15 * DAY, "success"],
        [20 * DAY, "failure"],
        [30 * DAY, "failure"],
      ],
      [
        [1 * DAY, 3],
        [4 * DAY, 3],
        [12 * DAY, 8],
      ],
    );
    expect(json.recent.runs).toBe(5);
    expect(json.recent.success_rate).toBeCloseTo(0.8, 4);
    expect(json.recent.cost_per_run_usd).toBeCloseTo(1.2, 4);
    expect(json.prior.runs).toBe(4);
    expect(json.prior.success_rate).toBeCloseTo(0.5, 4);
    expect(json.prior.cost_per_run_usd).toBeCloseTo(2, 4);
    expect(json.change?.success_rate).toBeCloseTo(0.3, 4);
    expect(json.change?.cost_per_run_usd).toBeCloseTo(-0.8, 4);
    for (const s of [
      "Improvement:",
      "80%",
      "(5 runs)",
      "$1.20/run",
      "50%",
      "(4 runs)",
      "$2.00/run",
      "Change:",
    ]) {
      expect(text).toContain(s);
    }
    expect(text).not.toContain("no runs");
  });

  test.each([
    [
      "recent",
      [
        [10 * DAY, "success"],
        [12 * DAY, "failure"],
      ] as Spec[],
      [[11 * DAY, 4]] as [number, number][],
    ],
    [
      "prior",
      [
        [1 * DAY, "success"],
        [2 * DAY, "success"],
        [3 * DAY, "failure"],
      ] as Spec[],
      [[1 * DAY, 3]] as [number, number][],
    ],
  ])("AC-3 and AC-4: empty %s window says no runs and has no change", (empty, specs, costs) => {
    const { json, text } = build(specs, costs);
    const key = empty as "recent" | "prior";
    const other = key === "recent" ? "prior" : "recent";
    expect(json[key].runs).toBe(0);
    expect(json[key].success_rate).toBeNull();
    expect(json[key].cost_per_run_usd).toBeNull();
    expect(json[other].runs).toBe(specs.length);
    expect(json[other].success_rate).not.toBeNull();
    expect(json.change).toBeNull();
    expect(text).toContain("Improvement:");
    expect(text).toContain("no runs");
    expect(text).not.toContain("Change:");
    expect(text).toContain(`(${specs.length} runs)`);
  });
});
