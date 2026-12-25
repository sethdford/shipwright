import { describe, expect, test } from "bun:test";
import {
  DEFAULT_DAEMON_CONFIG,
  parseDaemonConfig,
  renderDefaultDaemonConfigJson,
} from "./daemon-config";

describe("parseDaemonConfig", () => {
  test("applies defaults when config is empty object", () => {
    const res = parseDaemonConfig({});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.watchLabel).toBe(DEFAULT_DAEMON_CONFIG.watchLabel);
    expect(res.value.pollInterval).toBe(60);
    expect(res.value.maxParallel).toBe(2);
    expect(res.value.patrol.interval).toBe(3600);
    expect(res.value.priorityLabels).toEqual([
      "urgent",
      "p0",
      "high",
      "p1",
      "normal",
      "p2",
      "low",
      "p3",
    ]);
  });

  test("auto-enables selfOptimize when auto_template is true", () => {
    const res = parseDaemonConfig({ auto_template: true, self_optimize: false });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.autoTemplate).toBe(true);
    expect(res.value.selfOptimize).toBe(false);
  });

  test("parses nested health, alerts, patrol, and priority CSV", () => {
    const res = parseDaemonConfig({
      watch_label: "custom-watch",
      max_parallel: 4,
      priority_labels: "p0, p1, p2",
      health: { stale_timeout_s: 900, progress_based: false },
      alerts: { cfr_threshold: 25 },
      patrol: {
        max_issues: 3,
        auto_watch: true,
        checks: { recurring_failures: { threshold: 5 }, untested_scripts: { enabled: false } },
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.watchLabel).toBe("custom-watch");
    expect(res.value.maxParallel).toBe(4);
    expect(res.value.priorityLabels).toEqual(["p0", "p1", "p2"]);
    expect(res.value.health.staleTimeoutS).toBe(900);
    expect(res.value.health.progressBased).toBe(false);
    expect(res.value.alerts.cfrThreshold).toBe(25);
    expect(res.value.patrol.maxIssues).toBe(3);
    expect(res.value.patrol.autoWatch).toBe(true);
    expect(res.value.patrol.failuresThreshold).toBe(5);
    expect(res.value.patrol.untestedEnabled).toBe(false);
  });

  test("rejects invalid field types", () => {
    const res = parseDaemonConfig({ poll_interval: -5 });
    expect(res.ok).toBe(false);
  });

  test("renderDefaultDaemonConfigJson produces valid parseable JSON", () => {
    const text = renderDefaultDaemonConfigJson();
    const parsed = parseDaemonConfig(JSON.parse(text));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.watchLabel).toBe("shipwright");
  });
});

test("a config file with the old intelligence settings still loads", () => {
  const intelligence = { enabled: "auto", composer_enabled: "auto", ab_test_ratio: 0.2 };
  const old = parseDaemonConfig({ intelligence });
  expect(old.ok).toBe(true);
  expect(old).toEqual(parseDaemonConfig({}));
});
