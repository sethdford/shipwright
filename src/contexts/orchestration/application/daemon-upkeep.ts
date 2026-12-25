/** What the daemon does besides its issues: it watches and tunes itself, and patrols when idle. */
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { computeDaemonMetrics, type DaemonEvent } from "../domain/daemon-metrics";
import { tuneDaemon } from "../domain/daemon-tuning";
import { qualityDrop } from "../domain/quality-drop";
import { appendDaemonEvent, readDaemonJournalEvents } from "./daemon-journal";
import { runDaemonPatrol } from "./daemon-patrol";
import { tell } from "./daemon-usage-limit";
import type { WorkerLoopState } from "./daemon-worker";

const REVIEW_DAYS = 7;

export interface UpkeepOptions {
  readonly configPath?: string;
  readonly noGithub: boolean;
  readonly onLog?: (line: string) => void;
}

const last = (events: readonly DaemonEvent[], type: string): number =>
  events.findLastIndex((e) => e.type === type);

/** Tells a person once when too many of the last issues failed, and again only after it got better. */
async function watchQuality(
  ports: DaemonPorts,
  config: DaemonConfig,
  events: readonly DaemonEvent[],
  opts: UpkeepOptions,
): Promise<void> {
  const drop = qualityDrop(events, config.alerts);
  const told = last(events, "daemon.alert") > last(events, "daemon.alert_over");
  if ((drop !== null) === told) return;
  const at = new Date(ports.now()).toISOString();
  if (!drop) {
    await appendDaemonEvent(ports, "daemon.alert_over", at, {});
    return;
  }
  const data = { alerts: drop.why, cfr_pct: drop.failedPct, success_pct: drop.successPct };
  await appendDaemonEvent(ports, "daemon.alert", at, data);
  await tell(ports, config, opts, `Quality dropped: ${drop.why}`);
}

/** The first patrol comes one interval after the daemon's first start, never right at the start. */
async function patrolWhenIdle(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  events: readonly DaemonEvent[],
  opts: UpkeepOptions,
): Promise<void> {
  const before = events[last(events, "patrol.completed")] ?? events[0];
  const beforeMs = before?.ts ? Date.parse(before.ts) : ports.now();
  state.patrolAt = beforeMs + config.patrol.interval * 1000;
  if (ports.now() < state.patrolAt) return;
  if ((await ports.obs.queuedIssues()).length > 0) return;
  const { configPath, noGithub } = opts;
  state.patrolAt = ports.now() + config.patrol.interval * 1000;
  const run = await runDaemonPatrol(ports, { configPath, noGithub, dryRun: false });
  if (!run.ok) return opts.onLog?.(`patrol: ${run.error.message}`);
  const { findings, issuesCreated } = run.value.summary;
  opts.onLog?.(`patrol: ${findings.length} finding(s), ${issuesCreated} issue(s) filed`);
  for (const problem of run.value.problems) opts.onLog?.(problem);
}

/** Reviews the last week every `optimize_interval` cycles, and says what it changed and why. */
async function tune(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  events: readonly DaemonEvent[],
  opts: UpkeepOptions,
): Promise<void> {
  const report = computeDaemonMetrics(events, REVIEW_DAYS, Math.floor(ports.now() / 1000));
  const { config: tuned, changes, advice } = tuneDaemon(config, report);
  state.tuned = tuned;
  // A daemon that scales, by itself or with its fleet, keeps the number it worked out.
  if (state.scaledAt === undefined) state.effectiveParallel = tuned.maxParallel;
  const now = JSON.stringify([changes, advice]);
  if (!report || now === (state.tuning ?? "[[],[]]")) return;
  state.tuning = now;
  const { deploy_frequency, cycle_time, change_failure_rate, mttr } = report.dora;
  await appendDaemonEvent(ports, "daemon.optimize", new Date(ports.now()).toISOString(), {
    ...{ adjustments: changes.join(", "), advice: advice.join("; ") },
    ...{ cfr: change_failure_rate.pct, cycle_time: cycle_time.median_s },
    ...{ deploy_freq: deploy_frequency.value, mttr: mttr.avg_s },
  });
  opts.onLog?.(`Tuning: ${changes.join(", ") || "back to your own settings"}`);
  for (const line of advice) opts.onLog?.(`Advice: ${line}`);
}

export async function upkeep(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: WorkerLoopState,
  reaped: number,
  opts: UpkeepOptions,
): Promise<void> {
  const idle = state.active.size === 0 && ports.now() >= (state.patrolAt ?? 0);
  const tuneNow = config.selfOptimize && state.cycles % config.optimizeInterval === 0;
  state.cycles += 1;
  if (reaped === 0 && !idle && !tuneNow) return;
  const events = await readDaemonJournalEvents(ports.durability);
  if (!events.ok) return;
  if (reaped > 0) await watchQuality(ports, config, events.value, opts);
  if (tuneNow) await tune(ports, config, state, events.value, opts);
  if (idle) await patrolWhenIdle(ports, config, state, events.value, opts);
}
