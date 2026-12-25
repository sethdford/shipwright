import { describe, expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { fakeSafetyPorts, fixedIssues } from "../../../testing/fake-safety-ports";
import { runDaemonInit, runDaemonLogs, runDaemonStatus, runDaemonStop } from "./daemon-control";
import { appendDaemonEvent, DAEMON_CONTROL_STREAM } from "./daemon-journal";
import { runDaemonMetrics } from "./daemon-metrics";
import { runDaemonPatrol } from "./daemon-patrol";
import { runDaemonTriage } from "./daemon-triage";

describe("daemon control, metrics, triage, and patrol use cases", () => {
  test("runDaemonInit creates default config and reports exists on second call", async () => {
    const { ports } = createFakeDaemonPorts();
    const first = await runDaemonInit(ports);
    expect(first.ok && first.value.outcome).toBe("created");
    const second = await runDaemonInit(ports);
    expect(second.ok && second.value.outcome).toBe("exists");
  });

  test("runDaemonStatus reflects running PID and RunJournal active/completed jobs", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    controls.pid = 1234;
    controls.pidAlive = true;
    await appendDaemonEvent(ports, "daemon.started", "2026-10-14T11:00:00Z", {
      pid: 1234,
    });
    await appendDaemonEvent(ports, "daemon.poll", "2026-10-14T11:59:00Z", { active: 1 });
    await appendDaemonEvent(ports, "daemon.spawn", "2026-10-14T11:55:00Z", {
      issue: 10,
      title: "Fix bug",
    });
    await appendDaemonEvent(ports, "daemon.spawn", "2026-10-14T11:05:00Z", {
      issue: 9,
      title: "Done bug",
    });
    await appendDaemonEvent(ports, "daemon.reap", "2026-10-14T11:20:00Z", {
      issue: 9,
      result: "success",
      duration: "15m 0s",
    });
    controls.queued = [11, 12, 11];
    const status = await runDaemonStatus(ports);
    expect(status.ok).toBe(true);
    if (!status.ok) return;
    expect(status.value.running).toBe(true);
    expect(status.value.pid).toBe(1234);
    expect(status.value.activeJobs.map((j) => j.issue)).toEqual([10]);
    expect(status.value.completed.map((c) => c.issue)).toEqual([9]);
    expect(status.value.queued).toEqual([11, 12]);
  });

  test("runDaemonStop sends durable shutdown signal, cleans PID, and kills tmux", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    const missing = await runDaemonStop(ports);
    expect(missing.ok).toBe(false);

    controls.pid = 5678;
    controls.pidAlive = true;
    const stopped = await runDaemonStop(ports);
    expect(stopped.ok).toBe(true);
    expect(controls.pid).toBeNull();
    expect(controls.killedTmux).toContain("sw-daemon");
    const sig = await ports.durability.signals.take(DAEMON_CONTROL_STREAM, "shutdown");
    expect(sig.ok && sig.value?.name).toBe("shutdown");
  });

  test("runDaemonLogs reads the journal, and an older daemon's file when that is empty", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    const empty = await runDaemonLogs(ports, false, () => {});
    expect(empty.ok && empty.value.found).toBe(false);

    controls.logLines = ["from an older daemon"];
    const lines: string[] = [];
    const note = (type: string) => appendDaemonEvent(ports, type, "2026-10-14T11:59:00Z", {});
    await runDaemonLogs(ports, false, (line) => lines.push(line));
    expect(lines).toEqual(["from an older daemon"]);

    await note("daemon.poll");
    lines.length = 0;
    expect(await runDaemonLogs(ports, false, (line) => lines.push(line))).toEqual({
      ok: true,
      value: { found: true },
    });
    expect(lines).toEqual(["[2026-10-14T11:59:00Z] [daemon.poll] {}"]);
  });

  test("runDaemonLogs --follow shows each new event once", async () => {
    const { ports } = createFakeDaemonPorts();
    const note = (type: string) => appendDaemonEvent(ports, type, "2026-10-14T11:59:00Z", {});
    await note("daemon.started");
    const lines: string[] = [];
    let looks = 0;
    const sleep = async () => {
      if (++looks === 1) await note("daemon.poll");
      if (looks === 3) throw new Error("the person pressed Ctrl-C");
    };
    const following = { ...ports, runtime: { ...ports.runtime, sleep } };
    await expect(runDaemonLogs(following, true, (l) => lines.push(l))).rejects.toThrow("Ctrl-C");
    expect(lines.map((l) => l.split("] [")[1])).toEqual(
      ["daemon.started", "daemon.poll"].map((t) => `${t}] {}`),
    );
  });

  test("runDaemonMetrics reads the whole history and outputs JSON or human view", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    const nowSec = Math.floor(controls.nowMs / 1000);
    controls.legacyEvents = [
      { type: "pipeline.started", tsEpoch: nowSec - 600, issue: 1 },
      {
        type: "pipeline.completed",
        tsEpoch: nowSec - 300,
        issue: 1,
        result: "success",
        durationS: 300,
      },
    ];
    controls.legacyEvents.push({
      ...{ type: "stage.completed", tsEpoch: nowSec - 400, stage: "build", durationS: 90 },
    });
    await appendDaemonEvent(ports, "daemon.reap", new Date(controls.nowMs - 60_000).toISOString(), {
      issue: 1,
      result: "success",
      duration_s: 300,
    });
    const jsonRes = await runDaemonMetrics(ports, { periodDays: 7, json: true });
    expect(jsonRes.ok).toBe(true);
    if (!jsonRes.ok) return;
    const parsed = JSON.parse(jsonRes.value.output) as Record<string, unknown>;
    expect(parsed.period).toBe("7d");
  });

  test("runDaemonTriage refuses --no-github and scores open issues by priority and deps", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    const refused = await runDaemonTriage(ports, { noGithub: true, json: false });
    expect(refused.ok).toBe(false);

    controls.openIssues = [
      { number: 1, title: "Low", body: "depends on #99", labels: ["low"] },
      { number: 2, title: "Urgent bug", body: "fix crash", labels: ["p0", "bug"] },
    ];
    const res = await runDaemonTriage(ports, { noGithub: false, json: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.rows[0]?.issue).toBe(2);
    expect(res.value.rows[1]?.issue).toBe(1);
  });

  test("runDaemonPatrol respects dry-run and gates issue filing through checkIntake + fenced writer", async () => {
    const safety = fakeSafetyPorts({ issues: fixedIssues(ok([])) });
    const { ports, controls } = createFakeDaemonPorts({ safety });
    controls.scripts = ["sw-alpha.sh", "sw-alpha-test.sh", "sw-untested.sh"];

    const dry = await runDaemonPatrol(ports, { dryRun: true, noGithub: false });
    expect(dry.ok).toBe(true);
    if (!dry.ok) return;
    expect(dry.value.summary.findings.length).toBe(1);
    expect(dry.value.summary.issuesCreated).toBe(0);
    expect(controls.githubWriter.writes.length).toBe(0);

    const live = await runDaemonPatrol(ports, { dryRun: false, noGithub: false });
    expect(live.ok).toBe(true);
    if (!live.ok) return;
    expect(live.value.summary.issuesCreated).toBe(1);
    expect(controls.githubWriter.writes[0]?.op).toBe("createPatrol");
  });
});
