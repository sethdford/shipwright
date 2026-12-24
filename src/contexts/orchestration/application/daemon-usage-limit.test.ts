import { describe, expect, test } from "bun:test";
import { usageLimitLine } from "../../../shared/kernel/usage-limit-line";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { fakeSafetyPorts, MemoryPauseFlag, NOW } from "../../../testing/fake-safety-ports";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import type { DaemonPorts } from "../daemon-ports";
import { DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { renderDaemonStatus } from "../domain/daemon-render";
import { runDaemonStatus } from "./daemon-control";
import { DAEMON_EVENTS_STREAM } from "./daemon-journal";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { claimAndDispatchOne, createWorkerLoopState, pollAndEnqueueIssues } from "./daemon-worker";

const LIMIT = "5-hour limit reached – resets 3pm (UTC)";
const LIMITED_LOG = `  ✗ Stage plan failed: ${LIMIT}\n${usageLimitLine(LIMIT, "  ")}\n`;
const CONFIG = { ...DEFAULT_DAEMON_CONFIG, slackWebhook: "https://hooks.example/x" };
const OPTS = { noGithub: false, workerId: "w-1" };

function setup() {
  let clock = NOW;
  const durability = createInMemoryDurability(() => clock);
  const pauseFlag = new MemoryPauseFlag();
  const safety = fakeSafetyPorts({ pauseFlag, now: () => clock });
  const fake = createFakeDaemonPorts({ durability, safety });
  const notices: string[] = [];
  const notifier = { notify: async (_url: string, text: string) => void notices.push(text) };
  const ports: DaemonPorts = { ...fake.ports, notifier };
  const at = (ms: number) => {
    clock = ms;
    fake.controls.nowMs = ms;
  };
  return { ports, controls: fake.controls, pauseFlag, notices, at };
}

async function events(ports: DaemonPorts, type: string) {
  const rows = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
  return (rows.ok ? rows.value : []).filter((r) => r.type === type);
}

async function startTwo(s: ReturnType<typeof setup>, config = CONFIG) {
  s.controls.openIssues = [
    { number: 1, title: "One", body: "", labels: ["shipwright"] },
    { number: 2, title: "Two", body: "", labels: ["shipwright"] },
  ];
  const state = createWorkerLoopState(2);
  await pollAndEnqueueIssues(s.ports, config, state, OPTS);
  await claimAndDispatchOne(s.ports, config, state, OPTS);
  await claimAndDispatchOne(s.ports, config, state, OPTS);
  s.controls.openIssues = [
    ...s.controls.openIssues,
    { number: 3, title: "Three", body: "", labels: ["shipwright"] },
  ];
  await pollAndEnqueueIssues(s.ports, config, state, OPTS);
  return state;
}

describe("daemon usage-limit pause (#119)", () => {
  test("a usage limit pauses new work, leaves running jobs alone, and resumes by itself", async () => {
    const s = setup();
    const state = await startTwo(s);
    s.controls.pollResults.set(1, { state: "exited", exitCode: 1, logTail: LIMITED_LOG });
    await reapAndHeartbeatActive(s.ports, CONFIG, state, OPTS);

    const [paused] = await events(s.ports, "daemon.usage_limit_paused");
    expect(paused?.data).toMatchObject({ hit_count: 1, max_resumes: 20, snippet: LIMIT, issue: 1 });
    const resumeAt = Date.parse(String(paused?.data.resume_at));
    expect(new Date(resumeAt).getUTCHours()).toBe(15);
    expect(state.active.has(2)).toBe(true);
    expect(s.controls.killedTmux).toEqual([]);
    // The issue is not given up on: no failure comment, and a retry is queued.
    expect(s.controls.githubWriter.writes.some((w) => w.op === "comment" && w.issue === 1)).toBe(
      false,
    );

    // One poll at a time, so the running job keeps its lease, as in the daemon loop.
    for (let t = NOW + 60_000; t < resumeAt - 1000; t += 60_000) {
      s.at(t);
      await reapAndHeartbeatActive(s.ports, CONFIG, state, OPTS);
      expect(await claimAndDispatchOne(s.ports, CONFIG, state, OPTS)).toBe(false);
    }
    s.at(resumeAt - 1000);
    expect(await claimAndDispatchOne(s.ports, CONFIG, state, OPTS)).toBe(false);
    expect(s.controls.spawned.map((j) => j.issue)).toEqual([1, 2]);

    s.at(resumeAt);
    await reapAndHeartbeatActive(s.ports, CONFIG, state, OPTS);
    expect(await claimAndDispatchOne(s.ports, CONFIG, state, OPTS)).toBe(true);
    expect(await events(s.ports, "daemon.usage_limit_resumed")).toHaveLength(1);
    expect(s.notices.length).toBe(2);
    expect(s.notices[0]).toContain("Paused at a Claude usage limit");
    expect(s.notices[1]).toContain("taking new issues again");
  });

  test("on resume a fresh priority triage, not queue age, picks the next issue", async () => {
    const s = setup();
    const state = await startTwo(s);
    s.controls.pollResults.set(1, { state: "exited", exitCode: 1, logTail: LIMITED_LOG });
    await reapAndHeartbeatActive(s.ports, CONFIG, state, OPTS);
    const [paused] = await events(s.ports, "daemon.usage_limit_paused");
    const resumeAt = Date.parse(String(paused?.data.resume_at));
    s.controls.openIssues = [
      ...s.controls.openIssues,
      { number: 4, title: "Four", body: "", labels: ["shipwright", "urgent"] },
    ];
    await pollAndEnqueueIssues(s.ports, CONFIG, state, OPTS);
    for (let t = NOW + 60_000; t < resumeAt; t += 60_000) {
      s.at(t);
      await reapAndHeartbeatActive(s.ports, CONFIG, state, OPTS);
    }

    s.at(resumeAt);
    await reapAndHeartbeatActive(s.ports, CONFIG, state, OPTS);
    expect(await claimAndDispatchOne(s.ports, CONFIG, state, OPTS)).toBe(true);
    expect(s.controls.spawned.map((j) => j.issue)).toEqual([1, 2, 4]);
    const [retriaged] = await events(s.ports, "daemon.usage_limit_retriaged");
    expect(retriaged?.data.order).toEqual([4, 1, 3]);
  });

  test("a second job stopped by the same window does not count again", async () => {
    const s = setup();
    const state = await startTwo(s);
    s.controls.pollResults.set(1, { state: "exited", exitCode: 1, logTail: LIMITED_LOG });
    s.controls.pollResults.set(2, { state: "exited", exitCode: 1, logTail: LIMITED_LOG });
    await reapAndHeartbeatActive(s.ports, CONFIG, state, OPTS);
    expect(await events(s.ports, "daemon.usage_limit_paused")).toHaveLength(1);
    expect(state.usageLimit?.hitCount).toBe(1);
  });

  test("limit text that only the agent printed does not pause the daemon", async () => {
    const s = setup();
    const state = await startTwo(s);
    const quoted = `  Agent: error — ${usageLimitLine(LIMIT)}\n  ✗ Stage build failed: ${LIMIT}`;
    s.controls.pollResults.set(1, { state: "exited", exitCode: 1, logTail: quoted });
    await reapAndHeartbeatActive(s.ports, CONFIG, state, OPTS);
    expect(await events(s.ports, "daemon.usage_limit_paused")).toHaveLength(0);
    expect(await claimAndDispatchOne(s.ports, CONFIG, state, OPTS)).toBe(true);
  });

  test("past usage_limit_max_resumes it stops, across a restart, until an operator resumes", async () => {
    const s = setup();
    const config = { ...CONFIG, usageLimitMaxResumes: 0 };
    const state = await startTwo(s, config);
    s.controls.pollResults.set(1, { state: "exited", exitCode: 1, logTail: LIMITED_LOG });
    await reapAndHeartbeatActive(s.ports, config, state, OPTS);
    expect(await events(s.ports, "daemon.usage_limit_stopped")).toHaveLength(1);
    expect(s.notices[0]).toContain("Stopped at a Claude usage limit after 1/0 pauses");

    s.at(NOW + 30 * 86_400_000);
    const restarted = createWorkerLoopState(2);
    expect(await claimAndDispatchOne(s.ports, config, restarted, OPTS)).toBe(false);
    expect(restarted.usageLimit?.state).toBe("stopped_usage_limit");

    await s.pauseFlag.clear();
    expect(await claimAndDispatchOne(s.ports, config, restarted, OPTS)).toBe(true);
    expect(await events(s.ports, "daemon.usage_limit_cleared")).toHaveLength(1);
    expect(restarted.usageLimit?.hitCount).toBe(0);
  });

  test("daemon status shows the state, resume time, count and snippet, as text and data", async () => {
    const s = setup();
    const state = await startTwo(s);
    s.controls.pollResults.set(1, { state: "exited", exitCode: 1, logTail: LIMITED_LOG });
    await reapAndHeartbeatActive(s.ports, CONFIG, state, OPTS);
    const view = await runDaemonStatus(s.ports);
    if (!view.ok) throw new Error(view.error.message);
    const u = view.value.usageLimit;
    expect(u).toMatchObject({ state: "paused_usage_limit", hitCount: 1, maxResumes: 20 });
    expect(u.snippet).toBe(LIMIT);
    expect(new Date(String(u.resumeAt)).getUTCHours()).toBe(15);
    const text = renderDaemonStatus(view.value);
    expect(text).toContain(
      `⏸ Paused at a Claude usage limit until ${u.resumeAt} (1/20) — ${LIMIT}`,
    );
    expect(JSON.parse(JSON.stringify(view.value)).usageLimit.state).toBe("paused_usage_limit");
  });
});
