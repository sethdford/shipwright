import { describe, expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { fakeSafetyPorts, MemoryPauseFlag } from "../../../testing/fake-safety-ports";
import { DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { settleOrphan } from "./daemon-finish";
import { DAEMON_CONTROL_STREAM, DAEMON_ISSUE_POOL } from "./daemon-journal";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { runDaemonStart } from "./daemon-start";
import { claimAndDispatchOne, createWorkerLoopState, pollAndEnqueueIssues } from "./daemon-worker";

describe("daemon durable worker loop and start lifecycle", () => {
  test("pollAndEnqueueIssues skips in-progress and dependency-blocked issues", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    controls.openIssues = [
      { number: 1, title: "Active", body: "", labels: ["shipwright", "in-progress"] },
      { number: 2, title: "Blocked", body: "blocked by #50", labels: ["shipwright"] },
      { number: 3, title: "Ready", body: "simple fix", labels: ["shipwright", "p0"] },
    ];
    const state = createWorkerLoopState(2);
    const count = await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, {
      noGithub: false,
    });
    expect(count).toBe(1);

    const dispatched = await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, {
      noGithub: false,
      workerId: "w-1",
    });
    expect(dispatched).toBe(true);
    expect(state.active.has(3)).toBe(true);
    expect(controls.githubWriter.writes.some((w) => w.op === "labels" && w.issue === 3)).toBe(true);
  });

  test("claimAndDispatchOne stops when safety dispatch gates are closed (paused)", async () => {
    const pauseFlag = new MemoryPauseFlag({
      reason: "manual stop",
      since: "2026-10-14T11:00:00Z",
      resumeAfter: null,
    });
    const { ports, controls } = createFakeDaemonPorts({ safety: fakeSafetyPorts({ pauseFlag }) });
    controls.openIssues = [{ number: 5, title: "Task", body: "", labels: ["shipwright"] }];
    const state = createWorkerLoopState(2);
    await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false });

    const dispatched = await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, {
      noGithub: false,
      workerId: "w-1",
    });
    expect(dispatched).toBe(false);
    expect(controls.spawned.length).toBe(0);

    // Once the pause clears, the queued item must still be claimable (not failed/dropped).
    await pauseFlag.clear();
    const afterResume = await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, {
      noGithub: false,
      workerId: "w-1",
    });
    expect(afterResume).toBe(true);
    expect(controls.spawned.length).toBe(1);
    expect(state.active.has(5)).toBe(true);
  });

  test("reapAndHeartbeatActive completes succeeded job with fenced GitHub label update", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    controls.openIssues = [{ number: 7, title: "Ship feature", body: "", labels: ["shipwright"] }];
    const state = createWorkerLoopState(2);
    await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false });
    await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, {
      noGithub: false,
      workerId: "w-1",
    });
    const worker = state.active.get(7);
    expect(worker).toBeDefined();

    // Still running -> heartbeat only
    expect(
      await reapAndHeartbeatActive(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false }),
    ).toBe(0);
    expect(state.active.has(7)).toBe(true);

    // Exited 0 -> reap, clean worktree, update labels, mark WorkQueue succeeded
    controls.pollResults.set(7, { state: "exited", exitCode: 0, logTail: "done" });
    expect(
      await reapAndHeartbeatActive(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false }),
    ).toBe(1);
    expect(state.active.size).toBe(0);
    expect(controls.cleanedWorktrees).toContain("/tmp/wt-7");
    if (worker) {
      const outcome = await ports.durability.queue.outcome(worker.fence.workId);
      expect(outcome.ok && outcome.value).toBe("succeeded");
    }
  });

  test("a pipeline that waits for approval is not finished: its worktree stays (ADR-0047)", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    controls.openIssues = [{ number: 7, title: "Ship feature", body: "", labels: ["shipwright"] }];
    const state = createWorkerLoopState(2);
    await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false });
    const opts = { noGithub: false, workerId: "w-1" };
    await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, opts);
    const exited = { state: "exited", exitCode: 0, logTail: "" } as const;
    controls.pollResults.set(7, { ...exited, waitingAt: "merge" });
    await reapAndHeartbeatActive(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false });

    expect(state.active.size).toBe(0);
    expect(controls.cleanedWorktrees).toEqual([]);
    const [labels, comment] = controls.githubWriter.writes.slice(-2);
    // Without the watch label the next poll does not start the issue again.
    expect(labels?.detail).toEqual({ remove: ["in-progress", "shipwright"], add: [] });
    expect(comment?.detail).toContain("shipwright pipeline approve merge");
    expect(comment?.detail).toContain("A comment on the pull request says why.");
    const events = await ports.durability.journal.read("issue-7");
    expect(events.ok && events.value.at(-1)?.data.result).toBe("waiting");
  });

  test("a new daemon leaves the run that waits for a person as it is", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    controls.openIssues = [{ number: 7, title: "Ship feature", body: "", labels: ["shipwright"] }];
    const state = createWorkerLoopState(2);
    await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false });
    await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, {
      noGithub: false,
      workerId: "w-1",
    });
    const orphan = state.active.get(7);
    if (!orphan) throw new Error("expected a running job");
    controls.pidAlive = false;
    // Neither closed nor waiting: the pipeline died, and the issue is started again.
    expect(await settleOrphan(ports, DEFAULT_DAEMON_CONFIG, orphan, false)).toBe(false);

    controls.waitingRuns.set(7, {
      ...{ issue: 7, runId: "pipeline-1" },
      ...{ stage: "merge", worktree: "/tmp/wt-7" },
    });
    expect(await settleOrphan(ports, DEFAULT_DAEMON_CONFIG, orphan, false)).toBe(true);
    const [labels, comment] = controls.githubWriter.writes.slice(-2);
    expect(labels?.detail).toEqual({ remove: ["in-progress", "shipwright"], add: [] });
    expect(comment?.detail).toContain("in the `wt-7` folder");
    const events = await ports.durability.journal.read("issue-7");
    expect(events.ok && events.value.at(-1)?.data.result).toBe("waiting");
    // Handled once: when a person adds the label again, the issue starts over.
    expect(await settleOrphan(ports, DEFAULT_DAEMON_CONFIG, orphan, false)).toBe(false);
  });

  test("a pipeline over the hard time limit is stopped, then handled as a failure", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    controls.openIssues = [{ number: 7, title: "Hangs", body: "", labels: ["shipwright"] }];
    const state = createWorkerLoopState(2);
    await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false });
    const opts = { noGithub: false, workerId: "w-1" };
    await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, opts);
    let killed = 0;
    ports.workers.killJob = async () => void killed++;
    const reapWith = (hardLimitS: number) => {
      const health = { ...DEFAULT_DAEMON_CONFIG.health, hardLimitS };
      const later = { ...ports, now: () => ports.now() + 7200_000 };
      const config = { ...DEFAULT_DAEMON_CONFIG, health };
      return reapAndHeartbeatActive(later, config, state, { noGithub: false });
    };
    controls.pollResults.set(7, { state: "running" });
    for (const [limit, kills] of [
      [0, 0],
      [7300, 0],
      [3600, 1],
    ] as const) {
      expect(await reapWith(limit)).toBe(0);
      expect(killed).toBe(kills);
    }
    expect(controls.cleanedWorktrees).toEqual([]);

    controls.pollResults.set(7, { state: "exited", exitCode: 143, logTail: "Stage: build" });
    expect(await reapWith(3600)).toBe(1);
    const events = await ports.durability.journal.read("issue-7");
    const last = events.ok ? events.value.at(-1)?.data : undefined;
    expect(last).toMatchObject({ result: "failure", failure_class: "timeout" });
  });

  test("transient failure schedules durable retry with notBefore; auth failure escalates immediately", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    controls.openIssues = [
      { number: 11, title: "Flaky", body: "", labels: ["shipwright"] },
      { number: 12, title: "AuthErr", body: "", labels: ["shipwright"] },
    ];
    const state = createWorkerLoopState(2);
    await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false });
    await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, {
      noGithub: false,
      workerId: "w-1",
    });
    await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, {
      noGithub: false,
      workerId: "w-1",
    });

    controls.pollResults.set(11, {
      state: "exited",
      exitCode: 1,
      logTail: "HTTP 503 Service Unavailable",
    });
    controls.pollResults.set(12, {
      state: "exited",
      exitCode: 1,
      logTail: "API Error: 401 unauthorized",
    });
    await reapAndHeartbeatActive(ports, DEFAULT_DAEMON_CONFIG, state, { noGithub: false });

    // Auth failure escalated immediately with fenced comment & failure label
    expect(controls.githubWriter.writes.some((w) => w.op === "comment" && w.issue === 12)).toBe(
      true,
    );
    // Transient failure scheduled retry (not yet claimable until notBefore passes)
    expect(controls.githubWriter.writes.some((w) => w.op === "comment" && w.issue === 11)).toBe(
      false,
    );
    const earlyClaim = await ports.durability.queue.claim(DAEMON_ISSUE_POOL, "w-1", 60_000);
    expect(earlyClaim.ok && earlyClaim.value).toBeNull();
  });

  test("runDaemonStart starts nothing when the named config file is missing", async () => {
    const { ports, controls } = createFakeDaemonPorts();
    for (const detach of [false, true]) {
      const opts = { configPath: "/nofile", detach, noGithub: true, once: true };
      const res = await runDaemonStart(ports, opts);
      expect(!res.ok && res.error.message).toBe("Daemon config not found: /nofile");
    }
    expect(controls.detachedArgs).toHaveLength(0);
    expect(await ports.runtime.readPid()).toBeNull();
  });

  test("runDaemonStart refuses testMode, supports --detach, and runs --once cleanly", async () => {
    const { ports: testModePorts } = createFakeDaemonPorts({ testMode: true });
    const refused = await runDaemonStart(testModePorts, {
      detach: false,
      noGithub: true,
      once: true,
    });
    expect(refused.ok).toBe(false);

    const { ports, controls } = createFakeDaemonPorts();
    const detached = await runDaemonStart(ports, { detach: true, noGithub: true });
    expect(detached.ok && detached.value.mode).toBe("detached");
    expect(controls.detachedArgs.length).toBe(1);
    const deadPorts = createFakeDaemonPorts().ports;
    deadPorts.runtime.launchDetachedTmux = async () => ok(undefined);
    const dead = await runDaemonStart(deadPorts, { detach: true, noGithub: true });
    expect(!dead.ok && dead.error.message).toContain("did not come up");

    controls.pidAlive = false;
    const onceRes = await runDaemonStart(ports, { detach: false, noGithub: true, once: true });
    expect(onceRes.ok && onceRes.value.cycles).toBe(1);

    // --once with a ready issue spawns a worker, never kills it, and returns when it has finished.
    const { ports: oncePorts, controls: onceControls } = createFakeDaemonPorts();
    onceControls.openIssues = [
      { number: 91, title: "One-shot fix", body: "", labels: ["shipwright"] },
    ];
    const polls = [{ state: "running" as const }, { state: "running" as const }];
    oncePorts.workers.pollJob = async () =>
      polls.shift() ?? { state: "exited", exitCode: 0, logTail: "done" };
    let killed = 0;
    oncePorts.workers.killJob = async () => void killed++;
    const shot = await runDaemonStart(oncePorts, { detach: false, noGithub: false, once: true });
    expect(shot.ok && shot.value.cycles === 1).toBe(true);
    expect(onceControls.spawned).toHaveLength(1);
    expect(polls).toHaveLength(0);
    expect(killed).toBe(0);
    expect(shot.ok && shot.value.reaped).toBe(1);
    expect(onceControls.killedTmux).toHaveLength(0);

    // Pre-sent shutdown signal exits before running any cycle
    await ports.durability.signals.send({
      runId: DAEMON_CONTROL_STREAM,
      name: "shutdown",
      payload: {},
    });
    const stoppedEarly = await runDaemonStart(ports, { detach: false, noGithub: true });
    expect(stoppedEarly.ok && stoppedEarly.value.cycles).toBe(0);
  });
});
