import { expect, test } from "bun:test";
import { detectDurationAnomaly, updateEmaBaseline } from "./duration-anomaly";

test("computes anomalies (2x/3x) and EMA baselines", () => {
  expect(detectDurationAnomaly(181, 60).status).toBe("critical");
  expect(detectDurationAnomaly(150, 60).status).toBe("warning");
  expect(detectDurationAnomaly(119, 60).status).toBe("normal");
  expect(detectDurationAnomaly(100, null).status).toBe("unknown");
  expect(updateEmaBaseline(null, 100)).toBe(100);
  expect(updateEmaBaseline(100, 200)).toBe(110);
});
