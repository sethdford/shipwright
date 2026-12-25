import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { autoScalePlan } from "../domain/daemon-health";
import { checkBudget } from "./budget";
import { appendDaemonEvent } from "./daemon-journal";
import type { WorkerLoopState } from "./daemon-worker";

/** What is left of the daily budget. Null without one, and when nobody can read it. */
async function budgetLeft({ safety }: DaemonPorts): Promise<number | null> {
  const verdict = await checkBudget(safety, 0);
  return verdict.ok ? verdict.value.remainingUsd : null;
}

/** Sets how many jobs may run at once, and writes down each change with what limits it. */
export async function rescale(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
): Promise<void> {
  if (!config.autoScale) return;
  const { cpuCores, loadAvg1m, availMemGb } = await ports.runtime.systemResources();
  const plan = autoScalePlan({
    ...{ cpuCores, loadAvg1m, availMemGb },
    prevMax: state.effectiveParallel,
    minWorkers: config.minWorkers,
    maxWorkers: config.maxWorkers,
    workerMemGb: config.workerMemGb,
    remainingBudgetUsd: await budgetLeft(ports),
    estCostPerJobUsd: config.estCostPerJobUsd,
    queueDepth: config.maxWorkers,
    activeCount: state.active.size,
    avgVitalsHealth: null,
    fleetMaxParallel: null,
    adaptiveGradual: false,
    targetParallelSuccessRatePct: 100,
  });
  const limits = {
    max_by_cpu: plan.maxByCpu,
    max_by_mem: plan.maxByMem,
    ...(plan.maxByBudget === null ? {} : { max_by_budget: plan.maxByBudget }),
  };
  const now = JSON.stringify([plan.workers, limits]);
  if (now === state.scale) return;
  const from = state.effectiveParallel;
  state.effectiveParallel = plan.workers;
  state.scale = now;
  await appendDaemonEvent(ports, "daemon.scale", new Date(ports.now()).toISOString(), {
    ...{ from, to: plan.workers, ...limits },
    ...{ cpu_cores: cpuCores, avail_mem_gb: Math.round(availMemGb * 10) / 10 },
  });
}
