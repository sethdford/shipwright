import { expect, test } from "bun:test";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { type DaemonConfig, DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { appendDaemonEvent, DAEMON_EVENTS_STREAM } from "./daemon-journal";
import { upkeep } from "./daemon-upkeep";
import { createWorkerLoopState } from "./daemon-worker";

const HOUR_MS = 3_600_000;

function setup(more: Partial<DaemonConfig> = {}) {
  const { ports, controls } = createFakeDaemonPorts();
  const alerts = { degradationWindow: 2, cfrThreshold: 30, successThreshold: 50 };
  const config = { ...DEFAULT_DAEMON_CONFIG, alerts, ...more };
  const state = createWorkerLoopState(2);
  const log: string[] = [];
  const add = (type: string, data: Record<string, unknown> = {}) =>
    appendDaemonEvent(ports, type, new Date(controls.nowMs).toISOString(), data);
  const look = (reaped = 0) =>
    upkeep(ports, config, state, reaped, { noGithub: false, onLog: (l) => log.push(l) });
  const count = async (type: string) => {
    const read = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
    return read.ok ? read.value.filter((e) => e.type === type).length : 0;
  };
  return { ports, controls, state, log, add, look, count };
}

test("a drop in quality is told once, and again only after it got better", async () => {
  const { log, add, look, count } = setup();
  const reap = (issue: number, result: string) => add("daemon.reap", { issue, result });
  await reap(1, "success");
  await reap(2, "failure");
  await look(1);
  await reap(3, "failure");
  await look(1);
  expect(log).toEqual(["Quality dropped: 1 of the last 2 issues failed (#2)"]);
  for (const issue of [4, 5]) await reap(issue, "success");
  await look(1);
  expect(await count("daemon.alert_over")).toBe(1);
  await reap(6, "failure");
  await look(1);
  expect(await count("daemon.alert")).toBe(2);
});

test("an idle daemon patrols once per interval, and never while an issue waits", async () => {
  const { controls, state, add, look, count } = setup();
  await add("daemon.started");
  await look();
  expect(await count("patrol.completed")).toBe(0);
  controls.nowMs += HOUR_MS;
  controls.queued = [7];
  await look();
  expect(await count("patrol.completed")).toBe(0);
  controls.queued = [];
  await look();
  await look();
  expect(await count("patrol.completed")).toBe(1);
  controls.nowMs += HOUR_MS;
  state.active.set(7, {} as never);
  await look();
  expect(await count("patrol.completed")).toBe(1);
  state.active.clear();
  await look();
  expect(await count("patrol.completed")).toBe(2);
});

test("self_optimize changes the settings of the next cycles, and says so once", async () => {
  const { state, log, add, look, count } = setup({ selfOptimize: true, optimizeInterval: 2 });
  for (const issue of [1, 2, 3, 4, 5])
    await add("pipeline.completed", { issue, result: "success", duration_s: 5 * 3600 });
  for (const _ of [1, 2, 3]) await look();
  expect(state.tuned).toMatchObject({ maxParallel: 3, pollInterval: 30, autoTemplate: true });
  expect(state.effectiveParallel).toBe(3);
  expect(await count("daemon.optimize")).toBe(1);
  expect(log[0]).toBe(
    "Tuning: autoTemplate false to true, maxParallel 2 to 3, pollInterval 60 to 30",
  );
});

test("without self_optimize the settings stay as the person wrote them", async () => {
  const { state, look } = setup();
  await look();
  expect(state.tuned).toBeUndefined();
});
