import { describe, expect, test } from "bun:test";
import {
  classifyDoraBand,
  computeAiMetrics,
  computeDoraWindow,
  computeDxMetrics,
  type DoraEvent,
  doraTrendArrow,
  parseDoraArgs,
} from "./dora";

describe("dora domain", () => {
  test("parses all subcommands, defaults, help, and unknown errors", () => {
    expect(parseDoraArgs([])).toEqual({ ok: true, kind: "run", request: { subcommand: "show" } });
    expect(parseDoraArgs(["trends", "14"])).toEqual({
      ok: true,
      kind: "run",
      request: { subcommand: "trends", days: 14 },
    });
    expect(parseDoraArgs(["compare", "10", "20"])).toEqual({
      ok: true,
      kind: "run",
      request: { subcommand: "compare", currentDays: 10, previousDays: 20 },
    });
    expect(parseDoraArgs(["--help"])).toEqual({ ok: true, kind: "help" });
    expect(parseDoraArgs(["bogus"]).ok).toBe(false);
  });

  test("refuses a number of days that is not a safe whole number above 0", () => {
    for (const bad of ["", " 7", "+7", "1e3", "0x10", "9007199254740992"]) {
      expect(parseDoraArgs(["trends", bad])).toEqual({
        ok: false,
        error: `Invalid number of days: '${bad}' (must be a whole number, 1 or more)`,
      });
    }
  });

  test("classifies all 5 DORA metric bands accurately", () => {
    expect(classifyDoraBand("lead_time", 0.5)).toBe("Elite");
    expect(classifyDoraBand("lead_time", 5)).toBe("High");
    expect(classifyDoraBand("lead_time", 20)).toBe("Medium");
    expect(classifyDoraBand("lead_time", 40)).toBe("Low");
    expect(classifyDoraBand("deploy_frequency", 10)).toBe("Elite");
    expect(classifyDoraBand("deploy_frequency", 2)).toBe("High");
    expect(classifyDoraBand("deploy_frequency", 0.5)).toBe("Medium");
    expect(classifyDoraBand("deploy_frequency", 0.1)).toBe("Low");
    expect(classifyDoraBand("cfr", 10)).toBe("Elite");
    expect(classifyDoraBand("cfr", 25)).toBe("High");
    expect(classifyDoraBand("cfr", 40)).toBe("Medium");
    expect(classifyDoraBand("cfr", 60)).toBe("Low");
    expect(classifyDoraBand("mttr", 0.5)).toBe("Elite");
    expect(classifyDoraBand("mttr", 12)).toBe("High");
    expect(classifyDoraBand("mttr", 72)).toBe("Medium");
    expect(classifyDoraBand("mttr", 200)).toBe("Low");
    expect(classifyDoraBand("rework_rate", 4)).toBe("Elite");
    expect(classifyDoraBand("rework_rate", 12)).toBe("High");
    expect(classifyDoraBand("rework_rate", 25)).toBe("Medium");
    expect(classifyDoraBand("rework_rate", 50)).toBe("Low");
  });

  test("computes trend arrows with 5% deadband", () => {
    expect(doraTrendArrow(10, 0, "deploy_frequency")).toBe("→");
    expect(doraTrendArrow(12, 10, "deploy_frequency")).toBe("↑");
    expect(doraTrendArrow(8, 10, "cfr")).toBe("↓");
    expect(doraTrendArrow(10.2, 10, "lead_time")).toBe("→");
  });

  test("computes window DORA, MTTR, Rework Rate, DX, and AI metrics", () => {
    const now = 1_750_000_000;
    const events: DoraEvent[] = [
      {
        type: "pipeline.completed",
        tsEpoch: now - 7200,
        result: "failure",
        durationS: 1800,
        issueId: "1",
        costUsd: 1.5,
      },
      {
        type: "pipeline.completed",
        tsEpoch: now - 3600,
        result: "success",
        durationS: 3600,
        issueId: "1",
        costUsd: 2.5,
        selfHealCycles: 1,
      },
      {
        type: "pipeline.completed",
        tsEpoch: now - 1800,
        result: "success",
        durationS: 1800,
        issueId: "2",
        costUsd: 1.0,
        selfHealCycles: 0,
      },
      { type: "build.iteration", tsEpoch: now - 1900, iterationNum: 2 },
      { type: "loop.completed", tsEpoch: now - 1850, iterationNum: 4 },
      { type: "loop.context_efficiency", tsEpoch: now, inputTokens: 300, cachedTokens: 100 },
      { type: "loop.context_efficiency", tsEpoch: now, inputTokens: 100, cachedTokens: 100 },
      { type: "intelligence.prediction", tsEpoch: now - 800, result: "accurate" },
      { type: "cost.savings", tsEpoch: now - 700, amountUsd: 3.25 },
    ];
    const dora = computeDoraWindow(events, now, 7, 0);
    expect(dora.total).toBe(3);
    expect(dora.deployFreq).toBe(2);
    expect(dora.cycleTimeHours).toBe(1);
    expect(dora.cfr).toBe(33.3);
    expect(dora.mttrHours).toBe(1);
    expect(dora.reworkRate).toBe(33.3);

    const dx = computeDxMetrics(events);
    expect(dx.totalRuns).toBe(3);
    expect(dx.avgIterations).toBe(3);
    expect(computeDxMetrics([]).avgIterations).toBeNull();
    expect(dx.costPerIssue).toBe(1.66);

    const first = (result: string, issueId = "9") =>
      computeDxMetrics([{ type: "pipeline.completed", tsEpoch: now, issueId, result }]).ftpRate;
    expect([first("success"), first("failure")]).toEqual([100, 0]);

    const ai = computeAiMetrics(events);
    expect(ai.cacheHitRate).toBe(50);
    expect(ai.predictionAccuracy).toBe(100);
    expect(ai.modelRoutingSavings).toBe(3.25);
    expect(computeAiMetrics([])).toMatchObject({
      ...{ cacheHitRate: null, predictionAccuracy: null, modelRoutingSavings: null },
    });
  });
});
