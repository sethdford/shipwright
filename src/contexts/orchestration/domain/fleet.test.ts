import { describe, expect, test } from "bun:test";
import {
  parseFleetArgs,
  parseFleetConfigJson,
  parseFleetStateJson,
  sessionNameForRepo,
} from "./fleet";
import {
  computeFleetMetrics,
  parseEventsJsonl,
  serializeFleetConfigTemplate,
  serializeFleetState,
  serializeManagedDaemonConfig,
} from "./fleet-metrics";
import {
  renderFleetHelp,
  renderFleetMetricsHuman,
  renderFleetMetricsJson,
  renderFleetStatus,
} from "./fleet-render";

describe("fleet domain", () => {
  test("parses subcommands and flags", () => {
    expect(parseFleetArgs([]).subcommand).toBe("help");
    expect(parseFleetArgs(["--help"]).subcommand).toBe("help");
    expect(parseFleetArgs(["start", "--config", "/x.json"])).toMatchObject({
      subcommand: "start",
      configPath: "/x.json",
    });
    expect(parseFleetArgs(["metrics", "--period", "30", "--json"])).toMatchObject({
      subcommand: "metrics",
      periodDays: 30,
      jsonOutput: true,
    });
    expect(parseFleetArgs(["foobar"]).subcommand).toBe("unknown");
  });

  test("validates fleet config JSON and applies defaults", () => {
    expect(parseFleetConfigJson("bad json")).toEqual({ ok: false, reason: "invalid_json" });
    expect(parseFleetConfigJson('{"repos":[]}')).toEqual({ ok: false, reason: "empty_repos" });
    const parsed = parseFleetConfigJson(
      JSON.stringify({
        repos: [{ path: "/r/api", template: "hotfix", max_parallel: 5 }, { path: "/r/web" }],
        defaults: {
          watch_label: "go",
          pipeline_template: "standard",
          max_parallel: 3,
          model: "sonnet",
        },
      }),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.config.repos[0]).toMatchObject({
        template: "hotfix",
        maxParallel: 5,
        watchLabel: "go",
      });
      expect(parsed.config.repos[1]).toMatchObject({
        template: "standard",
        maxParallel: 3,
        model: "sonnet",
      });
    }
  });

  test("computes per-repo and aggregate metrics within period", () => {
    const now = 1_700_000_000;
    const raw = [
      JSON.stringify({
        ts_epoch: now - 100,
        type: "pipeline.completed",
        result: "success",
        repo: "api",
      }),
      JSON.stringify({
        ts_epoch: now - 50,
        type: "pipeline.completed",
        result: "failure",
        repo: "web",
      }),
      JSON.stringify({
        ts_epoch: now - 2_592_000,
        type: "pipeline.completed",
        result: "success",
        repo: "old",
      }),
    ].join("\n");
    const events = parseEventsJsonl(raw);
    const summary = computeFleetMetrics(events, 7, now);
    expect(summary).not.toBeNull();
    expect(summary?.aggregate.completed).toBe(2);
    expect(summary?.aggregate.successes).toBe(1);
    expect(summary?.aggregate.failures).toBe(1);
    if (summary) {
      expect(JSON.parse(renderFleetMetricsJson(summary)).aggregate.completed).toBe(2);
      expect(renderFleetMetricsHuman(summary, "2026-01-01T00:00:00Z")).toContain("TOTAL");
    }
  });

  test("round-trips state, config template, managed config, and renderers", () => {
    expect(sessionNameForRepo("api")).toBe("shipwright-fleet-api");
    const state = {
      startedAt: "2026-01-01T00:00:00Z",
      repos: {
        api: {
          path: "/r/api",
          session: "shipwright-fleet-api",
          template: "auto",
          maxParallel: 2,
          startedAt: "2026-01-01T00:00:00Z",
        },
      },
    };
    expect(parseFleetStateJson(serializeFleetState(state))).toEqual(state);
    expect(JSON.parse(serializeFleetConfigTemplate(["/r/api"])).repos).toHaveLength(1);
    expect(
      JSON.parse(
        serializeManagedDaemonConfig({
          path: "/r/api",
          template: "hotfix",
          maxParallel: 5,
          watchLabel: "deploy-me",
          model: "opus",
        }),
      ).max_parallel,
    ).toBe(5);
    expect(renderFleetHelp("4.1.0")).toContain("CONFIG FILE");
    expect(
      renderFleetStatus("4.1.0", "2026-01-01T00:00:00Z", [
        { repo: "api", running: true, active: "1", queued: "0", done: "2", lastPoll: "00:00:00" },
      ]),
    ).toContain("Total: 1 repos");
  });
});
