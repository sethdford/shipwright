import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import { DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import type { DaemonIssue } from "../domain/daemon-triage";
import { DAEMON_CONTROL_STREAM, DAEMON_ISSUE_POOL } from "./daemon-journal";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { runDaemonStart } from "./daemon-start";
import { wakeDaemon } from "./daemon-wake";
import {
  claimAndDispatchOne,
  createWorkerLoopState,
  pollAndEnqueueIssues,
  workerLeaseMs,
} from "./daemon-worker";

const CONFIG = DEFAULT_DAEMON_CONFIG;
const GH = { noGithub: false };
const CLAIM = { noGithub: false, workerId: "w-1" };
const AUTH_FAILURE = {
  state: "exited" as const,
  exitCode: 1,
  logTail: "API Error: 401 unauthorized",
};

/** Fake ports whose labels behave like GitHub: a repeated idempotency key changes nothing. */
function setup() {
  let clock = 0;
  const { ports, controls } = createFakeDaemonPorts({
    durability: createInMemoryDurability(() => clock),
  });
  clock = controls.nowMs;
  const labels = new Set(["shipwright"]);
  const seen = new Set<string>();
  const issue = (): DaemonIssue => ({ number: 7, title: "Task", body: "", labels: [...labels] });
  ports.issues.listOpenIssues = async () => ({
    ok: true,
    value: labels.has(CONFIG.watchLabel) ? [issue()] : [],
  });
  const record = controls.githubWriter.updateIssueLabels.bind(controls.githubWriter);
  controls.githubWriter.updateIssueLabels = async (fence, key, n, update) => {
    if (!seen.has(key)) {
      for (const l of update.remove ?? []) labels.delete(l);
      for (const l of update.add ?? []) labels.add(l);
    }
    seen.add(key);
    return record(fence, key, n, update);
  };
  const advance = (ms: number) => {
    clock += ms;
    controls.nowMs += ms;
  };
  return { ports, controls, labels, advance };
}

type Setup = ReturnType<typeof setup>;

async function cycle({ ports }: Setup, state = createWorkerLoopState(2)) {
  await reapAndHeartbeatActive(ports, CONFIG, state, GH);
  await pollAndEnqueueIssues(ports, CONFIG, state, GH);
  await claimAndDispatchOne(ports, CONFIG, state, CLAIM);
  return state;
}

describe("daemon dispatch safety", () => {
  test("an issue that failed for good is not queued again until a person relabels it", async () => {
    const s = setup();
    s.controls.pollResults.set(7, AUTH_FAILURE);
    const state = createWorkerLoopState(2);
    for (let i = 0; i < 10; i++) await cycle(s, state);
    expect(s.controls.spawned).toHaveLength(1);
    expect([...s.labels]).toEqual(["pipeline/failed"]);

    // The relabelled run writes its own labels: the first run's keys must not swallow them.
    s.labels.add("shipwright");
    for (let i = 0; i < 10; i++) await cycle(s, state);
    expect(s.controls.spawned).toHaveLength(2);
    expect([...s.labels]).toEqual(["pipeline/failed"]);
  });

  test("a pipeline that cannot start is reported on the issue, not left in-progress", async () => {
    const s = setup();
    s.ports.workers.spawnPipeline = async () => err({ kind: "failed", message: "no worktree" });
    for (let i = 0; i < 3; i++) await cycle(s);
    expect([...s.labels]).toEqual(["pipeline/failed"]);
    const comments = s.controls.githubWriter.writes.filter((w) => w.op === "comment");
    expect(comments).toHaveLength(1);
    expect(String(comments[0]?.detail)).toContain("no worktree");
  });

  test.each(["closedIssues", "unlabeled"] as const)(
    "an issue that a person withdrew while it was queued is not started (%s)",
    async (how) => {
      const s = setup();
      const state = createWorkerLoopState(2);
      await pollAndEnqueueIssues(s.ports, CONFIG, state, GH);
      s.labels.delete("shipwright");
      s.controls[how].add(7);
      const said: string[] = [];
      const opts = { ...CLAIM, onLog: (line: string) => void said.push(line) };
      expect(await claimAndDispatchOne(s.ports, CONFIG, state, opts)).toBe(false);
      expect(s.controls.spawned).toHaveLength(0);
      expect(said.join()).toContain("#7 was closed or lost its label");

      // It is free again: when the person wants it after all, it starts.
      s.labels.add("shipwright");
      s.controls[how].delete(7);
      await cycle(s, state);
      expect(s.controls.spawned).toHaveLength(1);
    },
  );

  test("an issue is started when GitHub cannot say whether it is still wanted", async () => {
    const s = setup();
    s.ports.issues.isIssueWanted = async () => err({ kind: "transient", message: "HTTP 502" });
    await cycle(s);
    expect(s.controls.spawned).toHaveLength(1);
  });

  test("a queued retry over the cap is escalated instead of dropped", async () => {
    const s = setup();
    s.labels.add("in-progress");
    await s.ports.durability.queue.enqueue({
      pool: DAEMON_ISSUE_POOL,
      runId: "issue-7",
      dedupeKey: "issue:7:attempt:99",
      payload: { issue: 7, title: "Task", template: "fast", retryAttempt: 99, attempts: [] },
    });
    await cycle(s);
    expect(s.controls.spawned).toHaveLength(0);
    expect([...s.labels]).toEqual(["pipeline/failed"]);
  });

  test("no setting retries an issue more than three times", async () => {
    const s = setup();
    const generous = { ...CONFIG, maxRetries: 50 };
    await s.ports.durability.queue.enqueue({
      pool: DAEMON_ISSUE_POOL,
      runId: "issue-7",
      dedupeKey: "issue:7:attempt:3",
      payload: { issue: 7, title: "Task", template: "fast", retryAttempt: 3, attempts: [] },
    });
    s.labels.delete(CONFIG.watchLabel);
    const state = await cycle(s);
    expect(s.controls.spawned).toHaveLength(1);
    s.controls.pollResults.set(7, { state: "exited", exitCode: 1, logTail: "HTTP 503" });
    await reapAndHeartbeatActive(s.ports, generous, state, GH);
    expect([...s.labels]).toContain("pipeline/failed");
    const comment = s.controls.githubWriter.writes.find((w) => w.op === "comment");
    expect(String(comment?.detail)).toContain("retry 4 is over the retry cap");
  });

  test("stopping the daemon gives its running issues back", async () => {
    const s = setup();
    s.ports.runtime.sleep = async () => {
      s.controls.shutdownFlag = true;
    };
    const run = await runDaemonStart(s.ports, { detach: false, noGithub: false });
    expect(run.ok).toBe(true);
    expect(s.controls.spawned).toHaveLength(1);
    expect([...s.labels]).toEqual(["shipwright"]);
    await cycle(s);
    expect(s.controls.spawned).toHaveLength(2);
  });

  test("a stop is noticed within a second, however long the poll interval is", async () => {
    const s = setup();
    const waits: number[] = [];
    s.ports.runtime.sleep = async (ms) => {
      waits.push(ms);
      s.controls.shutdownFlag = waits.length === 3;
    };
    expect((await runDaemonStart(s.ports, { detach: false, noGithub: false })).ok).toBe(true);
    expect(waits).toEqual([1000, 1000, 1000]);
  });

  test("a webhook makes the daemon look at once, and many at once make it look once", async () => {
    const s = setup();
    const waits: number[] = [];
    s.ports.runtime.sleep = async (ms) => {
      waits.push(ms);
      s.controls.shutdownFlag = waits.length === 4;
      if (waits.length > 1) return;
      s.controls.pid = 1;
      const event = { type: "webhook.received", data: { event: "issues", issue: 7 } };
      for (let i = 0; i < 3; i++) expect(await wakeDaemon(s.ports, event)).toEqual(ok(true));
    };
    const run = await runDaemonStart(s.ports, { detach: false, noGithub: false });
    expect(run.ok && run.value.cycles).toBe(2);
    expect(waits).toHaveLength(4);
  });

  test("a wake without a daemon is noted, and waits for nobody", async () => {
    const s = setup();
    const event = { type: "webhook.received", data: { event: "issues", issue: 7 } };
    expect(await wakeDaemon(s.ports, event)).toEqual(ok(false));
    const signals = s.ports.durability.signals;
    expect(await signals.take(DAEMON_CONTROL_STREAM, "wake")).toEqual(ok(null));
  });

  test("a stop that an earlier daemon never read does not end the next one", async () => {
    const s = setup();
    const stop = { runId: DAEMON_CONTROL_STREAM, name: "shutdown", payload: { pid: 1 } };
    await s.ports.durability.signals.send(stop);
    s.ports.runtime.sleep = async () => {
      s.controls.shutdownFlag = true;
    };
    const run = await runDaemonStart(s.ports, { detach: false, noGithub: false });
    expect(run.ok && run.value.cycles).toBe(1);
  });

  test("a pipeline left by a dead daemon is not started a second time while it runs", async () => {
    const s = setup();
    await cycle(s);
    s.ports.runtime.isPidAlive = async (pid) => pid === 9007;
    s.advance(workerLeaseMs(CONFIG) + 1);
    await cycle(s);
    expect(s.controls.spawned).toHaveLength(1);

    s.ports.runtime.isPidAlive = async () => false;
    s.advance(workerLeaseMs(CONFIG) + 1);
    await cycle(s);
    expect(s.controls.spawned).toHaveLength(2);
  });

  test("a pipeline that merged its work after the daemon died is finished, not run again", async () => {
    const s = setup();
    await cycle(s);
    s.ports.runtime.isPidAlive = async () => false;
    s.ports.issues.isIssueClosed = async () => ok(true);
    s.advance(workerLeaseMs(CONFIG) + 1);
    await cycle(s);
    expect(s.controls.spawned).toHaveLength(1);
    expect([...s.labels]).toContain("pipeline/complete");
    expect([...s.labels]).not.toContain("in-progress");
    expect(s.controls.cleanedWorktrees).toEqual(["/tmp/wt-7"]);
  });

  test("the lease outlives a long poll interval", () => {
    expect(workerLeaseMs(CONFIG)).toBe(180_000);
    expect(workerLeaseMs({ ...CONFIG, pollInterval: 5 })).toBe(120_000);
    expect(workerLeaseMs({ ...CONFIG, pollInterval: 600 })).toBe(1_800_000);
    expect(workerLeaseMs({ ...CONFIG, pollInterval: 1, workerLeaseS: 30 })).toBe(30_000);
    expect(workerLeaseMs({ ...CONFIG, workerLeaseS: 30 })).toBe(180_000);
  });
});
