import { expect, test } from "bun:test";
import { DEFAULT_DAEMON_CONFIG } from "./daemon-config";
import { computeDaemonMetrics, type DaemonEvent } from "./daemon-metrics";
import { tuneDaemon } from "./daemon-tuning";

const NOW_S = 1_800_000_000;
const config = DEFAULT_DAEMON_CONFIG;

function after(results: readonly ("success" | "failure")[], hours: number, base = config) {
  const events = results.map(
    (result, i): DaemonEvent => ({
      type: "pipeline.completed",
      ...{ tsEpoch: NOW_S - 100 + i, issue: i, result, durationS: hours * 3600 },
    }),
  );
  return tuneDaemon(base, computeDaemonMetrics(events, 7, NOW_S));
}
const runs = (ok: number, failed: number) => [
  ...Array<"success">(ok).fill("success"),
  ...Array<"failure">(failed).fill("failure"),
];

test("many failures bring the template with the most checks, some take a light one away", () => {
  expect(after(runs(5, 5), 1).changes).toEqual(["pipelineTemplate autonomous to full"]);
  expect(after(runs(7, 3), 1).changes).toEqual([]);
  const light = { ...config, pipelineTemplate: "fast" };
  expect(after(runs(7, 3), 1, light).config.pipelineTemplate).toBe("autonomous");
});

test("slow work gets one more slot and quicker polls, always from the person's own numbers", () => {
  const slow = after(runs(9, 0), 5).config;
  expect([slow.maxParallel, slow.pollInterval, slow.autoTemplate]).toEqual([3, 30, true]);
  const full = { ...config, maxParallel: 9, pollInterval: 5 };
  const same = after(runs(9, 0), 5, full).config;
  expect([same.maxParallel, same.pollInterval]).toEqual([9, 5]);
  expect(after(runs(9, 0), 3).changes).toEqual(["autoTemplate false to true"]);
});

test("a few runs say nothing, and what only a person can decide is advice", () => {
  expect(after(runs(1, 3), 9)).toEqual({ config, changes: [], advice: [] });
  expect(after(runs(5, 0), 1).advice).toHaveLength(1);
});
