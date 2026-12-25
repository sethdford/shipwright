import { describe, expect, test } from "bun:test";
import {
  autoScalePlan,
  isRateLimited,
  nextRateLimitState,
  trackConsecutiveFailure,
} from "./daemon-health";

describe("daemon-health", () => {
  test("autoScalePlan bounds workers by CPU, memory, budget, and queue depth", () => {
    const plan = autoScalePlan({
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
    // Limited by the budget: 15 / 5 = 3.
    expect(plan).toEqual({ workers: 3, maxByCpu: 6, maxByMem: 4, maxByBudget: 3 });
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
