import { describe, expect, test } from "bun:test";
import {
  computeDaemonMetrics,
  type DaemonEvent,
  doraGrade,
  evaluateDegradation,
  formatDuration,
  toMetricsJsonPayload,
} from "./daemon-metrics";

describe("daemon-metrics", () => {
  test("doraGrade grades all 4 metrics accurately", () => {
    expect(doraGrade("deploy_freq", 7)).toBe("Elite");
    expect(doraGrade("deploy_freq", 1)).toBe("High");
    expect(doraGrade("deploy_freq", 0.2)).toBe("Low");
    expect(doraGrade("cycle_time", 600)).toBe("Elite");
    expect(doraGrade("cycle_time", 100000)).toBe("Medium");
    expect(doraGrade("cycle_time", 700000)).toBe("Low");
    expect(doraGrade("cfr", 3)).toBe("Elite");
    expect(doraGrade("cfr", 40)).toBe("Low");
    expect(doraGrade("mttr", 1800)).toBe("Elite");
    expect(doraGrade("mttr", 200000)).toBe("Medium");
  });

  test("formatDuration formats seconds, minutes, and hours", () => {
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(125)).toBe("2m 5s");
    expect(formatDuration(3720)).toBe("1h 2m 0s");
  });

  test("an issue passes on the first try when its first run succeeds without a repair", () => {
    const run = (issue: number, result: string, selfHealCycles: number) => ({
      type: "pipeline.completed",
      tsEpoch: 1000,
      issue,
      result,
      selfHealCycles,
    });
    const runs = [
      run(1, "success", 0),
      run(2, "success", 1),
      run(3, "failure", 0),
      run(3, "success", 0),
      run(4, "success", 0),
    ];
    const report = computeDaemonMetrics(runs, 7, 2000);
    expect(report).toMatchObject({ first_pass_success: 2, first_pass_total: 4 });
    expect(report?.effectiveness).toEqual({ first_pass_pct: 50, avg_compound_cycles: 1.5 });
  });

  test("computeDaemonMetrics aggregates DORA, compound, autonomy, and patrol stats", () => {
    const now = 1_760_000_000;
    const events: DaemonEvent[] = [
      { type: "pipeline.started", tsEpoch: now - 3000, issue: 1 },
      {
        type: "pipeline.completed",
        tsEpoch: now - 2500,
        issue: 1,
        result: "failure",
        durationS: 500,
      },
      { type: "pipeline.started", tsEpoch: now - 2000, issue: 1 },
      {
        type: "pipeline.completed",
        tsEpoch: now - 1500,
        issue: 1,
        result: "success",
        durationS: 400,
      },
      { type: "compound.cycle", tsEpoch: now - 1400, issue: 1, cycle: 1, passed: true },
      { type: "daemon.spawn", tsEpoch: now - 1300, issue: 1 },
      { type: "daemon.reap", tsEpoch: now - 1200, issue: 1, result: "success" },
      { type: "patrol.completed", tsEpoch: now - 1100 },
      { type: "patrol.finding", tsEpoch: now - 1050 },
      { type: "patrol.issue_created", tsEpoch: now - 1000 },
    ];
    const report = computeDaemonMetrics(events, 7, now);
    expect(report).not.toBeNull();
    if (!report) return;
    expect(report.throughput.pipelines_completed).toBe(2);
    expect(report.throughput.successes).toBe(1);
    expect(report.throughput.failures).toBe(1);
    expect(report.dora.change_failure_rate.pct).toBe(50);
    expect(report.dora.mttr.avg_s).toBe(1000);
    expect(report.autonomy.autonomy_pct).toBe(100);
    expect(report.patrol.patrols_run).toBe(1);
    expect(report.patrol.findings).toBe(1);
    expect(report.patrol.issues_created).toBe(1);
    const json = toMetricsJsonPayload(report);
    expect(json.period).toBe("7d");
  });

  test("a run that only started has no grades, and still counts as an issue", () => {
    const now = 1_760_000_000;
    const report = computeDaemonMetrics([{ type: "daemon.spawn", tsEpoch: now, issue: 4 }], 7, now);
    const dora = report?.dora;
    expect(report?.throughput.issues_processed).toBe(1);
    expect([
      dora?.deploy_frequency,
      dora?.cycle_time,
      dora?.change_failure_rate,
      dora?.mttr,
    ]).toEqual(Array.from({ length: 4 }, () => expect.objectContaining({ grade: "No data" })));
  });

  test("computeDaemonMetrics returns null when no events fall in period", () => {
    const report = computeDaemonMetrics([{ type: "daemon.poll", tsEpoch: 1000 }], 7, 1_760_000_000);
    expect(report).toBeNull();
  });

  test("evaluateDegradation alerts when CFR exceeds threshold", () => {
    const events: DaemonEvent[] = Array.from({ length: 5 }, (_, i) => ({
      type: "pipeline.completed",
      result: i < 2 ? "failure" : "success",
      tsEpoch: 1000 + i,
    }));
    const alert = evaluateDegradation(events, {
      window: 5,
      cfrThreshold: 30,
      successThreshold: 50,
    });
    expect(alert).not.toBeNull();
    expect(alert?.cfrPct).toBe(40);
  });
});
