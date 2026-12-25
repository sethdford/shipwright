import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  claimAndDispatchOne,
  createWorkerLoopState,
  DEFAULT_DAEMON_CONFIG,
  pollAndEnqueueIssues,
  reapAndHeartbeatActive,
  runDaemonMetrics,
  runDaemonStart,
} from "../../contexts/orchestration";
import { createFakeDaemonPorts } from "../../testing/fake-daemon-ports";
import { FakeProcessRunner } from "../../testing/fake-process-runner";
import { createTestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { BunProcessRunner } from "../process/bun-process-runner";
import { RunHistoryReader } from "../state/run-history-reader";
import { FsDaemonConfigStore } from "./fs-daemon-config";
import { FsDaemonObservabilityReader } from "./fs-daemon-obs";
import { GhDaemonIssueSource } from "./gh-daemon-issues";
import { NodeDaemonRuntime } from "./node-daemon-runtime";

describe("daemon adapters and SqliteDurability integration", () => {
  test("FsDaemonConfigStore creates config once with mode 0600 and reads it back", async () => {
    const env = createTestEnv();
    try {
      const store = new FsDaemonConfigStore(env.root);
      const missing = await store.readConfig();
      expect(missing.ok && missing.value).toBeNull();

      const created = await store.writeDefaultConfig(
        ".claude/daemon-config.json",
        '{"watch_label":"sw"}\n',
      );
      expect(created.ok && created.value).toBe("created");
      const again = await store.writeDefaultConfig(".claude/daemon-config.json", "{}");
      expect(again.ok && again.value).toBe("exists");
      const read = await store.readConfig();
      expect(read.ok && (read.value as Record<string, unknown>).watch_label).toBe("sw");
    } finally {
      env.cleanup();
    }
  });

  test("a process that ended is not alive while its parent has not asked after it", async () => {
    const env = createTestEnv();
    const runner = new BunProcessRunner();
    const rt = new NodeDaemonRuntime(runner, env.stateDir, env.root, env.root, env.tmuxSocketName);
    // `sleep` never asks after the child of the shell it replaced, so that child stays a zombie.
    const parent = Bun.spawn(["sh", "-c", "true & echo $!; exec sleep 20"], { stdout: "pipe" });
    try {
      const { value } = await parent.stdout.getReader().read();
      const ended = Number(new TextDecoder().decode(value));
      for (let i = 0; i < 40 && (await rt.isPidAlive(ended)); i++) await Bun.sleep(50);
      expect(await rt.isPidAlive(ended)).toBe(false);
      expect(await rt.isPidAlive(parent.pid)).toBe(true);
    } finally {
      parent.kill();
      env.cleanup();
    }
  });

  test("NodeDaemonRuntime manages PID, lock, and shutdown flag inside isolated stateDir", async () => {
    const env = createTestEnv();
    try {
      const runner = new FakeProcessRunner([]);
      const rt = new NodeDaemonRuntime(
        runner,
        env.stateDir,
        env.root,
        env.root,
        env.tmuxSocketName,
      );
      expect(await rt.readPid()).toBeNull();
      expect((await rt.writePid(process.pid)).ok).toBe(true);
      expect(await rt.readPid()).toBe(process.pid);
      expect(await rt.isPidAlive(process.pid)).toBe(true);
      await rt.removePid();
      expect(await rt.readPid()).toBeNull();

      const lock1 = await rt.acquireStartLock();
      expect(lock1.ok).toBe(true);
      const lock2 = await rt.acquireStartLock();
      expect(lock2.ok).toBe(false);
      if (lock1.ok) lock1.value();

      await rt.touchShutdownFlag();
      expect(await rt.hasShutdownFlag()).toBe(true);
      await rt.removeShutdownFlag();
      expect(await rt.hasShutdownFlag()).toBe(false);
    } finally {
      env.cleanup();
    }
  });

  test("GhDaemonIssueSource parses open issues, closed state, and draft PRs", async () => {
    const runner = new FakeProcessRunner([
      {
        prefix: ["gh", "issue", "list"],
        result: {
          exitCode: 0,
          stdout: JSON.stringify([
            { number: 42, title: "Fix it", body: "desc", labels: [{ name: "shipwright" }] },
          ]),
          stderr: "",
        },
      },
      {
        prefix: ["gh", "issue", "view"],
        result: { exitCode: 0, stdout: JSON.stringify({ state: "CLOSED" }), stderr: "" },
      },
      {
        prefix: ["gh", "pr", "list"],
        result: {
          exitCode: 0,
          stdout: JSON.stringify([{ number: 88, title: "WIP #42", headRefName: "issue-42" }]),
          stderr: "",
        },
      },
    ]);
    const src = new GhDaemonIssueSource(runner);
    const listed = await src.listOpenIssues("shipwright", 10);
    expect(listed.ok && listed.value[0]?.number).toBe(42);
    const closed = await src.isIssueClosed(42);
    expect(closed.ok && closed.value).toBe(true);
    const wanted = async (state: string, name: string) => {
      const stdout = JSON.stringify({ state, labels: [{ name }] });
      const result = { exitCode: 0, stdout, stderr: "" };
      const one = new GhDaemonIssueSource(
        new FakeProcessRunner([{ prefix: ["gh", "issue"], result }]),
      );
      return one.isIssueWanted(42, "shipwright");
    };
    expect(await wanted("OPEN", "Shipwright")).toEqual({ ok: true, value: true });
    expect(await wanted("OPEN", "bug")).toEqual({ ok: true, value: false });
    expect(await wanted("CLOSED", "shipwright")).toEqual({ ok: true, value: false });
    const pr = await src.findDraftPrForIssue(42);
    expect(pr.ok && pr.value).toBe(88);
  });

  test("FsDaemonObservabilityReader reads legacy events, state, logs, memory, and scripts", async () => {
    const env = createTestEnv();
    try {
      const scriptsDir = join(env.root, "scripts");
      mkdirSync(scriptsDir, { recursive: true });
      writeFileSync(join(scriptsDir, "sw-demo.sh"), "#!/bin/bash\n");
      writeFileSync(
        join(env.stateDir, "events.jsonl"),
        '{"type":"pipeline.completed","result":"success","duration_s":120,"ts_epoch":1760000000}\n',
      );
      writeFileSync(
        join(env.stateDir, "daemon-state.json"),
        JSON.stringify({
          started_at: "2026-10-14T00:00:00Z",
          active_jobs: [],
          queued: [5],
          completed: [],
        }),
      );
      writeFileSync(join(env.stateDir, "daemon.log"), "line1\nline2\n");
      const memDir = join(env.stateDir, "memory", "repo1");
      mkdirSync(memDir, { recursive: true });
      writeFileSync(
        join(memDir, "failures.json"),
        JSON.stringify({ patterns: [{ pattern: "timeout", stage: "test", count: 4 }] }),
      );

      const obs = new FsDaemonObservabilityReader(
        env.stateDir,
        env.stateDir,
        scriptsDir,
        new RunHistoryReader(env.home, env.stateDir),
      );
      const events = await obs.readLegacyEvents();
      expect(events.ok && events.value?.length).toBe(1);
      const state = await obs.readLegacyState();
      expect(state?.queued).toEqual([5]);
      expect(await obs.readLogTail(5)).toEqual(["line1", "line2"]);
      expect(await obs.readScriptNames()).toEqual(["sw-demo.sh"]);
      const failures = await obs.readRecurringFailures();
      expect(failures[0]?.seenCount).toBe(4);
    } finally {
      env.cleanup();
    }
  });

  test("full daemon workflow backed by real SqliteDurability on disk", async () => {
    const env = createTestEnv();
    const db = SqliteDurability.open(join(env.stateDir, "durability.sqlite"));
    try {
      const { ports, controls } = createFakeDaemonPorts({ durability: db });
      controls.openIssues = [
        { number: 101, title: "Durable task", body: "", labels: ["shipwright"] },
      ];
      const state = createWorkerLoopState(2);

      expect(
        await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false }),
      ).toBe(1);
      expect(
        await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, {
          noGithub: false,
          workerId: "sqlite-w",
        }),
      ).toBe(true);
      controls.pollResults.set(101, { state: "exited", exitCode: 0, logTail: "ok" });
      expect(
        await reapAndHeartbeatActive(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false }),
      ).toBe(1);

      const metrics = await runDaemonMetrics(ports, { periodDays: 7, json: true });
      expect(metrics.ok).toBe(true);
      const runOnce = await runDaemonStart(ports, { detach: false, noGithub: true, once: true });
      expect(runOnce.ok && runOnce.value.cycles).toBe(1);
    } finally {
      db.close();
      env.cleanup();
    }
  });
});
