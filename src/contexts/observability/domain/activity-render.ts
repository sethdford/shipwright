import {
  type ActivityEvent,
  type ActivityStats,
  activityEventIcon,
  formatActivityMessage,
  formatActivityTimestamp,
} from "./activity";

export function renderActivityLine(ev: ActivityEvent): string {
  const tsFmt = formatActivityTimestamp(ev.ts);
  const icon = activityEventIcon(ev.type);
  const agentShort = ev.agent.slice(0, 12);
  const msg = formatActivityMessage(ev);
  return `${tsFmt}  ${icon}  ${agentShort}  ${ev.type}  ${msg}`;
}

export function renderActivitySnapshot(latest: readonly ActivityEvent[]): string {
  const lines = ["▸ Current agent activity snapshot:", ""];
  for (const ev of latest) {
    lines.push(`${ev.ts}  ${ev.agent}`);
    lines.push(`  └─ ${ev.type} (${ev.type})`);
    lines.push("");
  }
  return lines.join("\n");
}

export function renderActivityHistory(range: string, events: readonly ActivityEvent[]): string {
  const lines = [`▸ Activity from last ${range}:`, ""];
  for (const ev of events) {
    lines.push(renderActivityLine(ev));
  }
  return lines.join("\n");
}

export function renderActivityStats(stats: ActivityStats): string {
  return [
    "▸ Activity statistics:",
    "",
    `Total Events: ${stats.totalEvents}`,
    `Commits: ${stats.commits}`,
    `Tests: ${stats.tests}`,
    `Stages: ${stats.stages}`,
    `Pipelines: ${stats.pipelines}`,
    `Unique Agents: ${stats.uniqueAgents}`,
    `Time Range: ${stats.startTime} to ${stats.endTime}`,
  ].join("\n");
}

export function renderActivityAgents(latest: readonly ActivityEvent[]): string {
  const lines = ["▸ Known agents and last activity:", ""];
  for (const ev of latest) {
    lines.push(`${ev.ts}  ${ev.agent}  ${ev.type}`);
  }
  return lines.join("\n");
}
