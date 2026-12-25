import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import type { UsageLimitHit } from "../domain/usage-limit";
import {
  decideUsageLimit,
  describeUsageLimit,
  foldUsageLimit,
  resumeDue,
  USAGE_LIMIT_CLEARED,
  USAGE_LIMIT_PAUSED,
  USAGE_LIMIT_RESUMED,
  USAGE_LIMIT_RUNNING,
  USAGE_LIMIT_STOPPED,
  type UsageLimitView,
  usageLimitData,
} from "../domain/usage-limit-pause";
import { appendDaemonEvent, DAEMON_EVENTS_STREAM } from "./daemon-journal";
import { pause, readPause } from "./pause";

export interface UsageLimitState {
  usageLimit: UsageLimitView | null;
  retriage?: boolean;
}

interface Say {
  readonly noGithub: boolean;
  readonly onLog?: (line: string) => void;
}

/** The pause as the journal left it; read once, so that a restart keeps a pause or a stop. */
export async function loadUsageLimit(
  ports: DaemonPorts,
  state: UsageLimitState,
): Promise<UsageLimitView> {
  if (state.usageLimit) return state.usageLimit;
  const rows = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
  // Not kept when the read failed: the next poll must still find a pause that is written there.
  if (!rows.ok) return foldUsageLimit([]);
  state.usageLimit = foldUsageLimit(rows.value);
  return state.usageLimit;
}

/** Says it in the log, and to the webhook of the person when there is one. */
export async function tell(ports: DaemonPorts, config: DaemonConfig, say: Say, line: string) {
  say.onLog?.(line);
  if (!config.slackWebhook || !ports.notifier) return;
  await ports.notifier.notify(config.slackWebhook, `Shipwright daemon: ${line}`);
}

async function record(
  ports: DaemonPorts,
  type: string,
  data: Readonly<Record<string, unknown>>,
): Promise<void> {
  await appendDaemonEvent(ports, type, new Date(ports.now()).toISOString(), data);
}

/** A job stopped at a usage limit: pause new work, or stop once the pauses are used up. */
export async function noteUsageLimitHit(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: UsageLimitState,
  hit: UsageLimitHit & { readonly issue: number },
  say: Say,
): Promise<void> {
  const view = await loadUsageLimit(ports, state);
  const decision = decideUsageLimit(view, hit, ports.now(), config);
  if (decision.kind === "already") return;
  state.usageLimit = decision.view;
  const max = config.usageLimitMaxResumes;
  const data = { ...usageLimitData(decision.view, max), issue: hit.issue };
  const line = describeUsageLimit(decision.view, max) ?? "";
  if (decision.kind === "stop") {
    await record(ports, USAGE_LIMIT_STOPPED, data);
    // The pause flag holds a stop across restarts; `shipwright resume` is the operator's act.
    await pause(ports.safety, `stopped_usage_limit after ${decision.view.hitCount}/${max} pauses`);
  } else {
    await record(ports, USAGE_LIMIT_PAUSED, data);
  }
  await tell(ports, config, say, line);
}

async function operatorResumed(ports: DaemonPorts, noGithub: boolean): Promise<boolean> {
  const paused = await readPause(ports.safety, { github: !noGithub });
  return paused.ok && !paused.value.paused;
}

/**
 * False while a usage-limit pause or stop holds new work back. A pause ends by itself at its
 * resume time, without a call to Claude; a stop ends when an operator lifts the pause flag.
 */
export async function usageLimitAllowsDispatch(
  ports: DaemonPorts,
  config: DaemonConfig,
  state: UsageLimitState,
  say: Say,
): Promise<boolean> {
  const view = await loadUsageLimit(ports, state);
  if (view.state === "running") return true;
  if (view.state === "paused_usage_limit") {
    if (!resumeDue(view, ports.now())) return false;
    state.usageLimit = { ...USAGE_LIMIT_RUNNING, hitCount: view.hitCount, snippet: view.snippet };
    state.retriage = true;
    await record(ports, USAGE_LIMIT_RESUMED, { hit_count: view.hitCount });
    const count = `${view.hitCount}/${config.usageLimitMaxResumes}`;
    await tell(ports, config, say, `Usage limit window over (${count}): taking new issues again`);
    return true;
  }
  if (!(await operatorResumed(ports, say.noGithub))) return false;
  state.usageLimit = USAGE_LIMIT_RUNNING;
  state.retriage = true;
  await record(ports, USAGE_LIMIT_CLEARED, { hit_count: view.hitCount });
  await tell(
    ports,
    config,
    say,
    "Usage limit stop cleared by an operator: taking new issues again",
  );
  return true;
}
