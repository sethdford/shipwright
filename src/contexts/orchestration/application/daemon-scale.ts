import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { autoScalePlan } from "../domain/daemon-health";
import type { WorkerPool } from "../domain/fleet";
import { poolShare } from "../domain/fleet-pool";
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

/** How many jobs the fleet leaves to this repository. Null for a daemon that shares no workers. */
async function shareOf({ pool, repo = "" }: DaemonPorts, settings: WorkerPool | null) {
  return settings && poolShare(settings.total_workers, await pool.demand(), repo);
}

/** What this machine and the budget allow, for a daemon that scales by itself. */
async function autoScaled(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  active: number,
  fleetMaxParallel: number | null,
) {
  const { cpuCores, loadAvg1m, availMemGb } = await ports.runtime.systemResources();
  const plan = autoScalePlan({
    ...{ cpuCores, loadAvg1m, availMemGb, fleetMaxParallel },
    prevMax: state.effectiveParallel,
    minWorkers: config.minWorkers,
    maxWorkers: config.maxWorkers,
    workerMemGb: config.workerMemGb,
    remainingBudgetUsd: await budgetLeft(ports),
    estCostPerJobUsd: config.estCostPerJobUsd,
    queueDepth: config.maxWorkers,
    activeCount: active,
    avgVitalsHealth: null,
    adaptiveGradual: config.adaptiveThresholds,
    targetParallelSuccessRatePct: await recentSuccessPct(ports, config),
  });
  const limits = {
    max_by_cpu: plan.maxByCpu,
    max_by_mem: plan.maxByMem,
    ...(plan.maxByBudget === null ? {} : { max_by_budget: plan.maxByBudget }),
  };
  const machine = { cpu_cores: cpuCores, avail_mem_gb: Math.round(availMemGb * 10) / 10 };
  return { workers: plan.workers, limits, machine };
}

/** Sets how many jobs may run at once, and writes down each change with what limits it. */
export async function rescale(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  active = state.active.size,
): Promise<void> {
  const settings = await ports.pool.settings();
  if (!config.autoScale && !settings) return;
  const everyS = settings?.rebalance_interval_seconds ?? config.autoScaleInterval;
  if (ports.now() - (state.scaledAt ?? -Infinity) < everyS * 1000) return;
  state.scaledAt = ports.now();
  const share = await shareOf(ports, settings);
  const { workers, limits, machine } =
    config.autoScale || share === null
      ? await autoScaled(ports, config, state, active, share)
      : { workers: share, limits: {}, machine: {} };
  const all = { ...limits, ...(share === null ? {} : { max_by_fleet: share }) };
  const now = JSON.stringify([workers, all]);
  if (now === state.scale) return;
  const from = state.effectiveParallel;
  state.effectiveParallel = workers;
  state.scale = now;
  const at = new Date(ports.now()).toISOString();
  await appendDaemonEvent(ports, "daemon.scale", at, { from, to: workers, ...all, ...machine });
}
