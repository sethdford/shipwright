import { describe, expect, test } from "bun:test";
import {
  applyChaosPreset,
  DEFAULT_TWIN_MANIFEST,
  evaluateReplayOutcomes,
  parseTwinArgs,
  renderTwinReport,
  validateTwinManifest,
} from "./twin-env";

describe("Ephemeral Production-Twin Sandboxes", () => {
  test("validates default production-twin manifest cleanly", () => {
    expect(validateTwinManifest(DEFAULT_TWIN_MANIFEST)).toEqual({ ok: true, errors: [] });
  });

  test("evaluates replay SLOs, p95 latency, and chaos fault injection", () => {
    const report = evaluateReplayOutcomes(
      DEFAULT_TWIN_MANIFEST,
      [
        {
          id: "r1",
          path: "/api/v3/health",
          status: 200,
          latencyMs: 4,
          faultInjected: false,
          passed: true,
        },
        {
          id: "r2",
          path: "/webhooks/ci",
          status: 202,
          latencyMs: 30,
          faultInjected: true,
          passed: true,
        },
      ],
      true,
    );
    expect(report.sloPassed).toBe(true);
    expect(report.chaosFaultsInjected).toBe(1);
    expect(report.p95LatencyMs).toBe(30);
    expect(renderTwinReport(report)).toContain("PASSED");
    expect(renderTwinReport(report)).toContain("postgres=up");
  });

  test("fails SLO when error rate exceeds policy threshold", () => {
    const report = evaluateReplayOutcomes(DEFAULT_TWIN_MANIFEST, [
      { id: "r1", path: "/a", status: 503, latencyMs: 10, faultInjected: true, passed: false },
      { id: "r2", path: "/b", status: 200, latencyMs: 10, faultInjected: false, passed: true },
    ]);
    expect(report.errorRatePct).toBe(50);
    expect(report.sloPassed).toBe(false);
  });

  test("parses twin CLI args and applies chaos preset", () => {
    const parsed = parseTwinArgs(["chaos", "--chaos-rate", "0.5", "--json"]);
    expect(parsed).toEqual({
      subcommand: "chaos",
      manifestPath: undefined,
      chaosRate: 0.5,
      json: true,
    });
    const chaotic = applyChaosPreset(DEFAULT_TWIN_MANIFEST, 0.5);
    expect(chaotic.faults).toHaveLength(1);
    expect(chaotic.faults[0]?.rate).toBe(0.5);
  });
});
