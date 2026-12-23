import { expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { goOnSignal, PIPELINE_FACTS_EVENT } from "../../../shared/kernel/run-signals";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { fakeSafetyPorts } from "../../../testing/fake-safety-ports";
import { DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { queueApprovedRuns } from "./daemon-waiting";
import { claimAndDispatchOne, createWorkerLoopState, pollAndEnqueueIssues } from "./daemon-worker";

const OPTS = { noGithub: false, workerId: "w-1" };
const RUN = "pipeline-1";

const waitingPull = (number: number) => ({
  ...{ number, author: "someone", labels: ["shipwright"] },
  ...{ draft: false, approved: false },
});

/** Issue 7 has run up to `stage`, where its pipeline stopped for a person. */
async function waitingAt(stage: string) {
  const github = { waiting: 0 };
  const open = async () => ok(Array.from({ length: github.waiting }, (_, i) => waitingPull(i + 1)));
  const safety = fakeSafetyPorts({ pulls: { open } });
  const { ports, controls } = createFakeDaemonPorts({ safety });
  controls.openIssues = [{ number: 7, title: "Ship feature", body: "", labels: ["shipwright"] }];
  const state = createWorkerLoopState(2);
  await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, OPTS);
  await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, OPTS);
  controls.pollResults.set(7, { state: "exited", exitCode: 0, logTail: "", waitingAt: stage });
  await reapAndHeartbeatActive(ports, DEFAULT_DAEMON_CONFIG, state, OPTS);
  controls.pollResults.delete(7);
  controls.waitingRuns.set(7, { issue: 7, runId: RUN, stage, worktree: "/tmp/wt-7" });
  const { queue, journal, signals } = ports.durability;
  await queue.enqueue({ pool: "run", runId: RUN, dedupeKey: RUN, payload: {} });
  const lease = await queue.claim("run", "w", 60_000);
  if (!lease.ok || !lease.value) throw new Error("expected a lease");
  const data = { prUrl: "https://github.com/o/r/pull/42" };
  await journal.append(lease.value.fence, { type: PIPELINE_FACTS_EVENT, at: "", data });
  const next = async (noGithub = false) => {
    await queueApprovedRuns(ports, noGithub);
    return claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, OPTS);
  };
  const approve = (at: string) => signals.send({ runId: RUN, name: goOnSignal(at), payload: {} });
  return { ports, controls, state, next, approve, github, safety };
}

test("a waiting run goes on once, when a person approves its stage", async () => {
  const { controls, next, approve } = await waitingAt("review");
  expect(await next()).toBe(false);
  await approve("merge");
  expect(await next()).toBe(false);
  await approve("review");
  expect(await next()).toBe(true);
  expect(controls.spawned.at(-1)).toMatchObject({ issue: 7, title: "Ship feature", resume: true });
  expect(controls.spawned).toHaveLength(2);
  expect(await next()).toBe(false);
});

test("a run that waits to merge goes on when a person merged its pull request", async () => {
  const { controls, next } = await waitingAt("merge");
  controls.mergedPrs.add(41);
  expect(await next()).toBe(false);
  controls.mergedPrs.add(42);
  expect(await next(true)).toBe(false);
  expect(await next()).toBe(true);
  expect(controls.spawned.at(-1)?.resume).toBe(true);
});

test("a merged pull request does not approve a later stage", async () => {
  const { controls, next } = await waitingAt("deploy");
  controls.mergedPrs.add(42);
  expect(await next()).toBe(false);
});

test("a run that a person resumed while it was queued is not started twice", async () => {
  const { ports, controls, state, approve } = await waitingAt("merge");
  await approve("merge");
  await queueApprovedRuns(ports, false);
  controls.waitingRuns.clear();
  expect(await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, OPTS)).toBe(false);
  expect(controls.spawned).toHaveLength(1);
});

test("an approved run goes on although five pull requests wait, a new issue does not", async () => {
  const { ports, controls, state, next, approve, github } = await waitingAt("merge");
  github.waiting = 5;
  controls.openIssues = [{ number: 8, title: "New", body: "", labels: ["shipwright"] }];
  await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, OPTS);
  expect(await next()).toBe(false);
  await approve("merge");
  expect(await next()).toBe(true);
  expect(controls.spawned.at(-1)).toMatchObject({ issue: 7, resume: true });
  expect(await next()).toBe(false);

  github.waiting = 4;
  expect(await next()).toBe(true);
  expect(controls.spawned.at(-1)?.issue).toBe(8);
});

test("a pause stops an approved run too", async () => {
  const { controls, next, approve, safety } = await waitingAt("merge");
  await safety.pauseFlag.write("stop", "");
  await approve("merge");
  expect(await next()).toBe(false);
  await safety.pauseFlag.clear();
  expect(await next()).toBe(true);
  expect(controls.spawned.at(-1)?.resume).toBe(true);
});
