import { describe, expect, test } from "bun:test";
import {
  buildInitFleetConfigJson,
  buildManagedDaemonConfigJson,
  fleetName,
  parseFleetArgs,
  parseFleetConfig,
  sessionNameFor,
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
    expect(sessionNameFor("api")).toBe("shipwright-fleet-api");
  });

  test("metrics refuses a period that is not a whole number above 0", () => {
    const refused: [string[], string][] = [
      [["--period", "-5"], "-5"],
      [["--period=0"], "0"],
      [["--period", "1e3"], "1e3"],
      [["--period", "9007199254740993"], "9007199254740993"],
      [["--period"], ""],
      [["--period=", "--json"], ""],
    ];
    for (const [args, value] of refused) {
      expect(parseFleetArgs(["metrics", ...args])).toEqual({
        kind: "invalid",
        message: `Invalid --period: '${value}' (must be a whole number of days, 1 or more)`,
      });
    }
  });

  test("a repository is called by its folder, and by more when another has the same", () => {
    const paths = ["/a/work/api/", "/a/home/api", "/a/work/web", "/b/my.app", "/c/my-app"];
    const repos = paths.map((path) => ({ path }));
    expect(paths.map((path) => fleetName(path, repos))).toEqual([
      ...["work/api", "home/api", "web"],
      // In the name of a session both would be `my-app`.
      ...["b/my.app", "c/my-app"],
    ]);
    expect(sessionNameFor("b/my.app")).toBe("shipwright-fleet-b-my-app");
  });

  test("a worker pool counts only when it is on", () => {
    const poolOf = (worker_pool: object) => {
      const read = parseFleetConfig(JSON.stringify({ repos: [{ path: "/r" }], worker_pool }));
      return read.ok ? read.config.worker_pool : null;
    };
    expect(poolOf({ enabled: false, total_workers: 3 })).toBeUndefined();
    const usual = { total_workers: 12, rebalance_interval_seconds: 120 };
    expect(poolOf({ enabled: true })).toEqual(usual);
    expect(poolOf({ enabled: true, total_workers: 3 })).toEqual({ ...usual, total_workers: 3 });
  });

  test("a config file with the old shared_events setting still loads", () => {
    const repos = [{ path: "/r" }];
    const old = parseFleetConfig(JSON.stringify({ repos, shared_events: true }));
    expect(old).toEqual(parseFleetConfig(JSON.stringify({ repos })));
    expect(old.ok).toBe(true);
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
    expect(renderFleetHelp("4.1.0")).toContain("CONFIG FILE");
  });

  test("computes per-repo and aggregate DORA metrics with period filter", () => {
    const now = 1_700_000_000;
    const lines = [
      {
        ts: "",
        ts_epoch: now - 100,
        type: "pipeline.completed",
        result: "success",
        repo: "api",
      },
      {
        ts: "",
        ts_epoch: now - 90,
        type: "pipeline.completed",
        result: "failure",
        repo: "web",
      },
      {
        ts: "",
        ts_epoch: now - 86_400 * 30,
        type: "pipeline.completed",
        result: "success",
        repo: "old",
      },
    ];
    const report = computeFleetMetrics(lines, 7, now);
    expect(report).not.toBeNull();
    if (!report) return;
    expect(report.aggregate).toEqual({ completed: 2, successes: 1, failures: 1 });
    expect(JSON.parse(renderFleetMetricsJson(report)).aggregate.completed).toBe(2);
    expect(renderFleetMetricsTable(report, "2026-01-01T00:00:00Z")).toContain("TOTAL");
  });
});
