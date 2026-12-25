import { expect, test } from "bun:test";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { fakeSafetyPorts, fixedCosts } from "../../../testing/fake-safety-ports";
import { DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { DAEMON_EVENTS_STREAM } from "./daemon-journal";
import { rescale } from "./daemon-scale";
import { createWorkerLoopState } from "./daemon-worker";

const config = {
  ...DEFAULT_DAEMON_CONFIG,
  ...{ autoScale: true, minWorkers: 1, maxWorkers: 8, workerMemGb: 1, estCostPerJobUsd: 5 },
};

async function scaledWith(dailyBudgetUsd: number | null) {
  const costs = fixedCosts(dailyBudgetUsd === null ? null : { limitUsd: dailyBudgetUsd });
  const { ports } = createFakeDaemonPorts({ safety: fakeSafetyPorts({ costs }) });
  const state = createWorkerLoopState(2);
  await rescale(ports, config, state);
  await rescale(ports, config, state);
  const events = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
  const told = events.ok ? events.value.filter((e) => e.type === "daemon.scale") : [];
  return { workers: state.effectiveParallel, told: told.map((e) => e.data) };
}

test("the auto-scaler starts no more jobs than the daily budget pays for, and says so once", async () => {
  const limits = { from: 2, max_by_cpu: 3, max_by_mem: 8, cpu_cores: 4, avail_mem_gb: 8 };
  expect(await scaledWith(12)).toEqual({
    workers: 2,
    told: [{ ...limits, to: 2, max_by_budget: 2 }],
  });
  expect(await scaledWith(null)).toEqual({ workers: 3, told: [{ ...limits, to: 3 }] });
});

const API = "acme/api";
const pool = { total_workers: 6, rebalance_interval_seconds: 120 };

function inFleet(queued: number) {
  const made = createFakeDaemonPorts();
  made.controls.pool = {
    settings: async () => pool,
    demand: async () => [
      { repo: API, active: 0, queued },
      { repo: "acme/web", active: 1, queued: 0 },
    ],
  };
  return { controls: made.controls, ports: { ...made.ports, repo: API } };
}

test("a daemon of a fleet runs as many jobs as its share, worked out anew after a while", async () => {
  const { ports, controls } = inFleet(9);
  const state = createWorkerLoopState(2);
  const own = { ...config, autoScale: false };
  await rescale(ports, own, state);
  expect(state.effectiveParallel).toBe(5);
  controls.pool = { ...inFleet(1).controls.pool };
  await rescale(ports, own, state);
  expect(state.effectiveParallel).toBe(5);
  controls.nowMs += pool.rebalance_interval_seconds * 1000;
  await rescale(ports, own, state);
  expect(state.effectiveParallel).toBe(3);
  const events = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
  expect(events.ok && events.value.map(({ data }) => data)).toEqual([
    { from: 2, to: 5, max_by_fleet: 5 },
    { from: 5, to: 3, max_by_fleet: 3 },
  ]);
});

test("a daemon that scales by itself goes by its share too", async () => {
  const state = createWorkerLoopState(2);
  // This machine has room for three, the fleet leaves five; then it leaves one.
  await rescale(inFleet(9).ports, config, state);
  expect(state.effectiveParallel).toBe(3);
  const { ports, controls } = inFleet(9);
  controls.pool = { ...controls.pool, settings: async () => ({ ...pool, total_workers: 2 }) };
  const small = createWorkerLoopState(2);
  await rescale(ports, config, small);
  expect(small.effectiveParallel).toBe(1);
});
