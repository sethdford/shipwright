import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { autoScalePlan } from "../domain/daemon-health";
import { successPct } from "../domain/quality-drop";
import { checkBudget } from "./budget";
import { appendDaemonEvent, readDaemonJournalEvents } from "./daemon-journal";
import type { WorkerLoopState } from "./daemon-worker";

/** What is left of the daily budget. Null without one, and when nobody can read it. */
async function budgetLeft({ safety }: DaemonPorts): Promise<number | null> {
  const verdict = await checkBudget(safety, 0);
  return verdict.ok ? verdict.value.remainingUsd : null;
}

/** How the last issues went. The gradual scaler adds no jobs while most of them fail. */
async function recentSuccessPct(ports: DaemonPorts, config: DaemonConfig): Promise<number> {
  if (!config.adaptiveThresholds) return 100;
  const events = await readDaemonJournalEvents(ports.durability);
  return events.ok ? successPct(events.value, config.alerts.degradationWindow) : 100;
}

/** Sets how many jobs may run at once, and writes down each change with what limits it. */
export async function rescale(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  active = state.active.size,
): Promise<void> {
  if (!config.autoScale) return;
  if (ports.now() - (state.scaledAt ?? -Infinity) < config.autoScaleInterval * 1000) return;
  state.scaledAt = ports.now();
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
    activeCount: active,
    avgVitalsHealth: null,
    fleetMaxParallel: null,
    adaptiveGradual: config.adaptiveThresholds,
    targetParallelSuccessRatePct: await recentSuccessPct(ports, config),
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
