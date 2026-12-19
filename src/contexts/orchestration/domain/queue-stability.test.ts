import { describe, expect, test } from "bun:test";
import { assessQueueStability } from "./queue-stability";

describe("PatchGuard Queue Stability (PatchGuard.lean)", () => {
  test("reports stable M/M/1 steady-state backlog when verified throughput mu > arrival lambda", () => {
    const res = assessQueueStability({
      arrivalRatePerWindow: 6,
      verifiedThroughputPerWindow: 10,
      windowHours: 24,
      currentBacklog: 4,
    });
    expect(res.stable).toBe(true);
    expect(res.regime).toBe("stable");
    expect(res.utilization).toBe(0.6);
    // L = 0.6 / (1 - 0.6) = 1.5
    expect(res.expectedSteadyStateBacklog).toBe(1.5);
    expect(res.projectedBacklogDeltaPerWindow).toBe(-4);
    expect(res.projectedBacklogAfter5Windows).toBe(0);
    expect(res.recommendedConcurrencyMultiplier).toBe(1);
  });

  test("flags saturated regime when 0.85 <= rho < 1", () => {
    const res = assessQueueStability({
      arrivalRatePerWindow: 9,
      verifiedThroughputPerWindow: 10,
    });
    expect(res.stable).toBe(true);
    expect(res.regime).toBe("saturated");
    expect(res.utilization).toBe(0.9);
    expect(res.expectedSteadyStateBacklog).toBe(9);
    expect(res.recommendedConcurrencyMultiplier).toBe(2);
  });

  test("flags diverging backlog growth when arrival lambda >= verified throughput mu", () => {
    const res = assessQueueStability({
      arrivalRatePerWindow: 12,
      verifiedThroughputPerWindow: 5,
      currentBacklog: 10,
    });
    expect(res.stable).toBe(false);
    expect(res.regime).toBe("diverging");
    expect(res.expectedSteadyStateBacklog).toBeNull();
    expect(res.projectedBacklogDeltaPerWindow).toBe(7);
    expect(res.projectedBacklogAfter5Windows).toBe(45);
    // ceil(12 / (0.8 * 5)) = ceil(3) = 3
    expect(res.recommendedConcurrencyMultiplier).toBe(3);
  });

  test("handles zero arrivals gracefully", () => {
    const res = assessQueueStability({
      arrivalRatePerWindow: 0,
      verifiedThroughputPerWindow: 0,
    });
    expect(res.stable).toBe(true);
    expect(res.utilization).toBe(0);
    expect(res.recommendedConcurrencyMultiplier).toBe(1);
  });
});
