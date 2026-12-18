import { describe, expect, test } from "bun:test";
import {
  allocateWorkersProportional,
  buildInitFleetConfigJson,
  buildManagedDaemonConfigJson,
  parseFleetArgs,
  parseFleetConfig,
  sessionNameForRepo,
} from "./fleet";
import { computeFleetMetrics } from "./fleet-metrics";
import { renderFleetHelp, renderFleetMetricsJson, renderFleetMetricsTable } from "./fleet-render";

describe("fleet domain", () => {
  test("parses subcommands and flags", () => {
    expect(parseFleetArgs([])).toEqual({ kind: "help" });
    expect(parseFleetArgs(["start", "--config", "f.json"])).toEqual({
      kind: "start",
      configPath: "f.json",
    });
    expect(parseFleetArgs(["metrics", "--period", "30", "--json"])).toEqual({
      kind: "metrics",
      periodDays: 30,
      json: true,
    });
    expect(parseFleetArgs(["discover", "--org", "acme"])).toEqual({
      kind: "discover",
      passThrough: ["--org", "acme"],
    });
    expect(parseFleetArgs(["foobar"])).toEqual({ kind: "unknown", raw: "foobar" });
    expect(sessionNameForRepo("/tmp/repos/api")).toBe("shipwright-fleet-api");
  });

  test("validates fleet config and builds managed/init configs", () => {
    expect(parseFleetConfig("not json")).toEqual({ ok: false, error: "invalid_json" });
    expect(parseFleetConfig('{"repos":[]}')).toEqual({ ok: false, error: "empty_repos" });
    const okCfg = parseFleetConfig(
      '{"repos":[{"path":"/r/api","template":"hotfix","max_parallel":5}],"defaults":{"model":"opus"}}',
    );
    expect(okCfg.ok).toBe(true);
    if (okCfg.ok && okCfg.config.repos[0]) {
      const managed = JSON.parse(
        buildManagedDaemonConfigJson(okCfg.config.repos[0], okCfg.config.defaults),
      );
      expect(managed.pipeline_template).toBe("hotfix");
      expect(managed.max_parallel).toBe(5);
    }
    expect(JSON.parse(buildInitFleetConfigJson(["/r/a"])).repos).toHaveLength(1);
    expect(allocateWorkersProportional([6, 3, 1], 10)).toEqual([6, 3, 1]);
    expect(allocateWorkersProportional([0, 0], 6)).toEqual([3, 3]);
    expect(renderFleetHelp("4.1.0")).toContain("CONFIG FILE");
  });

  test("computes per-repo and aggregate DORA metrics with period filter", () => {
    const now = 1_700_000_000;
    const lines = [
      JSON.stringify({
        ts_epoch: now - 100,
        type: "pipeline.completed",
        result: "success",
        repo: "api",
      }),
      JSON.stringify({
        ts_epoch: now - 90,
        type: "pipeline.completed",
        result: "failure",
        repo: "web",
      }),
      JSON.stringify({
        ts_epoch: now - 86_400 * 30,
        type: "pipeline.completed",
        result: "success",
        repo: "old",
      }),
    ].join("\n");
    const report = computeFleetMetrics(lines, 7, now);
    expect(report).not.toBeNull();
    if (!report) return;
    expect(report.aggregate).toEqual({ completed: 2, successes: 1, failures: 1 });
    expect(JSON.parse(renderFleetMetricsJson(report)).aggregate.completed).toBe(2);
    expect(renderFleetMetricsTable(report, "2026-01-01T00:00:00Z")).toContain("TOTAL");
  });
});
