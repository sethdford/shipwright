import { expect, test } from "bun:test";
import type { Durability } from "../../../shared/kernel/durability";
import { err } from "../../../shared/kernel/result";
import { goOnSignal } from "../../../shared/kernel/run-signals";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import { DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { runDaemonStatus } from "./daemon-control";
import { settleOrphan } from "./daemon-finish";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { queueApprovedRuns } from "./daemon-waiting";
import { claimAndDispatchOne, createWorkerLoopState, pollAndEnqueueIssues } from "./daemon-worker";

const ISSUES = [7, 8, 9].map((number) => ({
  ...{ number, title: `Feature ${number}`, body: "" },
  labels: ["shipwright"],
}));

/** Two daemons with a disk of their own, on one shared store. */
function twoMachines(clock = { ms: Date.parse("2026-10-14T12:00:00Z") }) {
  const durability = createInMemoryDurability(() => clock.ms);
  const machine = (name: string) => {
    const { ports, controls } = createFakeDaemonPorts({ durability, machine: name });
    controls.openIssues = ISSUES;
    controls.nowMs = clock.ms;
    const state = createWorkerLoopState(1);
    const opts = { noGithub: false, workerId: `w@${name}` };
    const dispatch = () => claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, opts);
    const poll = () => pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, opts);
    const reap = () => reapAndHeartbeatActive(ports, DEFAULT_DAEMON_CONFIG, state, opts);
    return { ports, controls, state, dispatch, poll, reap };
  };
  return { clock, a: machine("a"), b: machine("b") };
}

const issuesOf = (spawned: readonly { readonly issue: number }[]) => spawned.map((s) => s.issue);

test("each machine works on its own issue, and max_parallel is per daemon", async () => {
  const { a, b } = twoMachines();
  await a.poll();
  await b.poll();
  expect(await a.dispatch()).toBe(true);
  expect(await b.dispatch()).toBe(true);
  expect(issuesOf(a.controls.spawned)).toEqual([7]);
  expect(issuesOf(b.controls.spawned)).toEqual([8]);
});

test("only the machine with the worktree goes on with a run that a person approved", async () => {
  const { a, b } = twoMachines();
  await a.poll();
  await a.dispatch();
  a.controls.pollResults.set(7, { state: "exited", exitCode: 0, logTail: "", waitingAt: "review" });
  await a.reap();
  a.controls.waitingRuns.set(7, {
    ...{ issue: 7, runId: "pipeline-1" },
    ...{ stage: "review", worktree: "/tmp/wt-7" },
  });
  const signal = { runId: "pipeline-1", name: goOnSignal("review"), payload: {} };
  await a.ports.durability.signals.send(signal);
  await queueApprovedRuns(a.ports, false);

  await b.dispatch();
  expect(issuesOf(b.controls.spawned)).toEqual([8]);
  await a.dispatch();
  expect(a.controls.spawned.at(-1)).toMatchObject({ issue: 7, resume: true });
});

test("a pipeline of a machine that can't be asked is not started twice before the time limit", async () => {
  const { a, b, clock } = twoMachines();
  await a.poll();
  await a.dispatch();
  const running = a.state.active.get(7);
  if (!running) throw new Error("expected a running job");
  b.controls.pidAlive = false;
  const settle = () => settleOrphan(b.ports, DEFAULT_DAEMON_CONFIG, running, false);
  expect(await settle()).toBe(true);
  b.controls.nowMs = clock.ms + DEFAULT_DAEMON_CONFIG.health.hardLimitS * 1000;
  expect(await settle()).toBe(false);
});

test("a store that can't be read starts nothing twice and does not look like an empty one", async () => {
  const { a } = twoMachines();
  await a.poll();
  await a.dispatch();
  const running = a.state.active.get(7);
  if (!running) throw new Error("expected a running job");
  a.controls.pidAlive = false;
  const down = async () => err({ kind: "failed" as const, message: "no route to host" });
  const { journal } = a.ports.durability;
  const durability: Durability = { ...a.ports.durability, journal: { ...journal, read: down } };
  const ports = { ...a.ports, durability };
  expect(await settleOrphan(ports, DEFAULT_DAEMON_CONFIG, running, false)).toBe(true);
  expect(await runDaemonStatus(ports)).toMatchObject({
    ok: false,
    error: { message: "no route to host" },
  });
});
