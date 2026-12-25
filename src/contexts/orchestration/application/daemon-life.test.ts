import { expect, test } from "bun:test";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { DAEMON_EVENTS_STREAM } from "./daemon-journal";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { claimAndDispatchOne, createWorkerLoopState, pollAndEnqueueIssues } from "./daemon-worker";

const HOUR_MS = 3_600_000;

async function runningIssue(progressBased = true, staleTimeoutS = 100 * HOUR_MS) {
  const { ports, controls } = createFakeDaemonPorts();
  const health = {
    ...DEFAULT_DAEMON_CONFIG.health,
    ...{ hardLimitS: 0, staleChecksBeforeWarn: 2, staleChecksBeforeKill: 3 },
    ...{ progressBased, staleTimeoutS },
  };
  const config = { ...DEFAULT_DAEMON_CONFIG, health };
  const github = { noGithub: false };
  const state = createWorkerLoopState(1);
  controls.openIssues = [{ number: 7, title: "Hangs", body: "", labels: ["shipwright"] }];
  await pollAndEnqueueIssues(ports, config, state, github);
  await claimAndDispatchOne(ports, config, state, { ...github, workerId: "w-1" });
  let killed = 0;
  ports.workers.killJob = async () => void killed++;
  controls.pollResults.set(7, { state: "running" });
  const log: string[] = [];
  const check = async (mark?: string) => {
    if (mark) controls.lifeMarks.set(7, mark);
    else controls.lifeMarks.delete(7);
    controls.nowMs += HOUR_MS;
    await reapAndHeartbeatActive(ports, config, state, { ...github, onLog: (l) => log.push(l) });
    return killed;
  };
  const types = async () => {
    const read = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
    return read.ok ? read.value.map((entry) => entry.type) : [];
  };
  return { ports, controls, check, log, types };
}

test("a run that hangs is reported once, then stopped and handled as a failure", async () => {
  const { ports, controls, check, log, types } = await runningIssue();
  for (const _ of [0, 1, 2]) expect(await check("a")).toBe(0);
  expect(log).toEqual(["#7: no output and no change for 120 min"]);
  expect(await check("a")).toBe(1);
  // Still there: the next look forces it, and says nothing more.
  expect(await check("a")).toBe(2);
  expect(log).toHaveLength(2);
  expect((await types()).slice(-2)).toEqual(["daemon.stalled", "daemon.stuck_kill"]);

  controls.pollResults.set(7, { state: "exited", exitCode: 143, logTail: "Stage: build" });
  await check("a");
  const events = await ports.durability.journal.read("issue-7");
  const last = events.ok ? events.value.at(-1)?.data : undefined;
  expect(last).toMatchObject({ result: "failure", failure_class: "timeout" });
});

test("a run that writes anything goes on", async () => {
  const { check, log } = await runningIssue();
  for (const mark of ["a", "a", "b", "b", "c", "c", "d", "d"]) expect(await check(mark)).toBe(0);
  expect(log).toEqual([]);
});

test("the time that a person has paused the run does not count", async () => {
  const { check, log } = await runningIssue();
  for (const mark of ["a", "a", undefined, "a", "a"]) expect(await check(mark)).toBe(0);
  expect(log).toEqual([]);
});

test("health.progress_based: false switches the check off", async () => {
  const { check, log } = await runningIssue(false);
  for (const _ of Array(6)) expect(await check("a")).toBe(0);
  expect(log).toEqual([]);
});

test("health.stale_timeout_s warns by the clock too, however slowly the checks come", async () => {
  const { check, log } = await runningIssue(true, 1800);
  for (const _ of Array(3)) await check("a");
  expect(log).toEqual(["#7: no output and no change for 60 min"]);
});
