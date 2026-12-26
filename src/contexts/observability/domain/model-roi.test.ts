import { describe, expect, test } from "bun:test";
import { computeModelRoi, parseRoiArgs, renderModelRoiTable } from "./model-roi";

describe("model-roi domain", () => {
  test("parses ROI CLI flags", () => {
    expect(parseRoiArgs(["--days", "14", "--json"])).toEqual({
      ok: true,
      kind: "run",
      request: { days: 14, json: true },
    });
    expect(parseRoiArgs(["--period", "7"])).toEqual({
      ok: true,
      kind: "run",
      request: { days: 7, json: false },
    });
    expect(parseRoiArgs([])).toEqual({
      ok: true,
      kind: "run",
      request: { days: 30, json: false },
    });
    expect(parseRoiArgs(["--help"])).toEqual({ ok: true, kind: "help" });
  });

  test("refuses --days and --period values that are not whole numbers of 1 or more", () => {
    for (const flag of ["--days", "--period"]) {
      for (const value of ["-5", "0", "1.5", "abc", "30x"]) {
        const parsed = parseRoiArgs([flag, value]);
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) {
          expect(parsed.error).toContain(flag);
          expect(parsed.error).toContain(value);
        }
      }
      expect(parseRoiArgs([flag]).ok).toBe(false);
    }
  });

  test("attributes cost per merged PR, rework, mutation kill score, and recommends routing shift", () => {
    const now = 1_766_000_000;
    const events = [
      // Sonnet: 4/4 merged, low cost ($1.50/PR), zero rework -> Grade A
      {
        type: "pipeline.completed",
        tsEpoch: now - 100,
        result: "success",
        outcome: "merged",
        model: "sonnet",
        costUsd: 1.5,
      },
      {
        type: "pipeline.completed",
        tsEpoch: now - 200,
        result: "success",
        outcome: "merged",
        model: "sonnet",
        costUsd: 1.5,
      },
      {
        type: "pipeline.completed",
        tsEpoch: now - 300,
        result: "success",
        outcome: "merged",
        model: "sonnet",
        costUsd: 1.5,
      },
      {
        type: "pipeline.completed",
        tsEpoch: now - 400,
        result: "success",
        outcome: "merged",
        model: "sonnet",
        costUsd: 1.5,
      },
      { type: "quality.mutation_run", tsEpoch: now - 50, model: "sonnet", mutationScorePct: 92 },
      // Opus: 2/3 merged, high cost ($9/PR), high rework -> triggers recommendation
      {
        type: "pipeline.completed",
        tsEpoch: now - 500,
        result: "success",
        outcome: "merged",
        model: "opus",
        costUsd: 6.0,
        selfHealCycles: 1,
      },
      {
        type: "pipeline.completed",
        tsEpoch: now - 600,
        result: "success",
        outcome: "merged",
        model: "opus",
        costUsd: 6.0,
        selfHealCycles: 2,
      },
      {
        type: "pipeline.completed",
        tsEpoch: now - 700,
        result: "failed",
        model: "opus",
        costUsd: 6.0,
      },
    ];
    const report = computeModelRoi(events, 30, now, "2026-12-18T13:00:00Z");
    expect(report.totalRuns).toBe(7);
    expect(report.totalMerged).toBe(6);
    expect(report.totalCostUsd).toBe(24);
    expect(report.blendedCostPerMergedPrUsd).toBe(4);

    const sonnet = report.models.find((m) => m.model === "sonnet");
    const opus = report.models.find((m) => m.model === "opus");
    expect(sonnet?.costPerMergedPrUsd).toBe(1.5);
    expect(sonnet?.riskGrade).toBe("A");
    expect(sonnet?.avgMutationKillPct).toBe(92);
    expect(opus?.costPerMergedPrUsd).toBe(9);
    expect(opus?.reworkRatePct).toBeGreaterThan(60);
    expect(report.recommendations.some((r) => r.includes("sonnet") && r.includes("opus"))).toBe(
      true,
    );
    expect(renderModelRoiTable(report)).toContain("ROUTING & QUALITY RECOMMENDATIONS");
  });

  test("a run that ended well without merging a pull request is not counted as merged", () => {
    const now = 1_766_000_000;
    const run = { type: "pipeline.completed", tsEpoch: now - 100, model: "opus", costUsd: 2 };
    const events = [
      { ...run, result: "success", outcome: "merged" },
      { ...run, result: "success", outcome: "pr_open" },
      { ...run, result: "success" },
      { ...run, result: "failure", outcome: "failed" },
    ];
    const [row] = computeModelRoi(events, 30, now, "2026-12-23T00:00:00Z").models;
    expect([row?.runs, row?.merged, row?.failed]).toEqual([4, 1, 1]);
    expect(row?.costPerMergedPrUsd).toBe(8);
  });

  test("money spent on a model without a finished run gets no grade", () => {
    const now = 1_766_000_000;
    const events = [{ type: "cost.record", tsEpoch: now - 100, model: "opus", costUsd: 2 }];
    const report = computeModelRoi(events, 30, now, "2026-12-23T00:00:00Z");
    expect(report.models[0]).toMatchObject({ runs: 0, totalCostUsd: 2, riskGrade: null });
    expect(renderModelRoiTable(report)).toMatch(/opus +0 +— +— +n\/a +— +—/);
  });
});
