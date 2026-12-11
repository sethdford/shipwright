import { describe, expect, test } from "bun:test";
import {
  assessProgress,
  computeAutoScale,
  isRateLimited,
  mapVitalsVerdict,
  nextRateLimitState,
  trackConsecutiveFailure,
} from "./daemon-health";

describe("daemon-health", () => {
  test("mapVitalsVerdict maps all vitals verdicts", () => {
    expect(mapVitalsVerdict("continue")).toBe("healthy");
    expect(mapVitalsVerdict("warn")).toBe("slowing");
    expect(mapVitalsVerdict("intervene")).toBe("stalled");
    expect(mapVitalsVerdict("abort")).toBe("stuck");
  });

  test("assessProgress detects stalled and stuck on repeated errors or no progress", () => {
    const snap = {
      stage: "build",
      iteration: 1,
      diffLines: 10,
      filesChanged: 1,
      lastError: "boom",
      ts: "2026-10-13T00:00:00Z",
    };
    const r1 = assessProgress(null, snap, { checksBeforeWarn: 2, checksBeforeKill: 4 });
    expect(r1.verdict).toBe("healthy");
    const r2 = assessProgress(r1.history, snap, { checksBeforeWarn: 2, checksBeforeKill: 4 });
    expect(r2.verdict).toBe("slowing");
    const r3 = assessProgress(r2.history, snap, { checksBeforeWarn: 2, checksBeforeKill: 4 });
    expect(r3.verdict).toBe("stalled");
    const r4 = assessProgress(r3.history, snap, { checksBeforeWarn: 2, checksBeforeKill: 4 });
    expect(r4.verdict).toBe("stuck");
  });

  test("computeAutoScale bounds workers by CPU, memory, budget, and queue depth", () => {
    const target = computeAutoScale({
      prevMax: 2,
      minWorkers: 1,
      maxWorkers: 8,
      cpuCores: 8,
      loadAvg1m: 1,
      availMemGb: 16,
      workerMemGb: 4,
      remainingBudgetUsd: 15,
      estCostPerJobUsd: 5,
      queueDepth: 5,
      activeCount: 1,
      avgVitalsHealth: 90,
      fleetMaxParallel: null,
      adaptiveGradual: false,
      targetParallelSuccessRatePct: 100,
    });
    expect(target).toBe(3); // limited by budget 15 / 5 = 3
  });

  test("nextRateLimitState backs off after 3 failures and resets on success", () => {
    let s = { consecutiveFailures: 0, backoffUntilSec: 0 };
    s = nextRateLimitState(s, false, 100);
    s = nextRateLimitState(s, false, 101);
    expect(isRateLimited(s, 101)).toBe(false);
    s = nextRateLimitState(s, false, 102);
    expect(isRateLimited(s, 105)).toBe(true);
    expect(s.backoffUntilSec).toBe(132);
    s = nextRateLimitState(s, true, 140);
    expect(s.consecutiveFailures).toBe(0);
    expect(isRateLimited(s, 140)).toBe(false);
  });

  test("trackConsecutiveFailure triggers auto-pause at 3 consecutive failures of same class", () => {
    let s = { cls: null as string | null, count: 0 };
    let r = trackConsecutiveFailure(s, "auth");
    expect(r.shouldAutoPause).toBe(false);
    s = r.next;
    r = trackConsecutiveFailure(s, "auth");
    expect(r.shouldAutoPause).toBe(false);
    s = r.next;
    r = trackConsecutiveFailure(s, "auth");
    expect(r.shouldAutoPause).toBe(true);
    expect(r.next.count).toBe(3);
  });
});
