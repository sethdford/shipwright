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
