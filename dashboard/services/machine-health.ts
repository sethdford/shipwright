import { existsSync, readFileSync } from "node:fs";

export interface MachineHealthAgentLike {
  machine: string;
  heartbeat_age_s: number;
}

export interface EnrichedMachineInfo {
  name: string;
  host: string;
  role: string;
  max_workers: number;
  active_workers: number;
  registered_at: string;
  ssh_user?: string;
  shipwright_path?: string;
  status: "online" | "degraded" | "offline";
  health: {
    daemon_running: boolean;
    heartbeat_count: number;
    last_heartbeat_s_ago: number;
  };
}

function readPersistedHealth(healthFile: string, name: string, host: string) {
  let daemonRunning = false;
  let heartbeatCount = 0;
  let lastHeartbeatSAgo = 9999;
  try {
    if (existsSync(healthFile)) {
      const healthData = JSON.parse(readFileSync(healthFile, "utf-8"));
      const mHealth = healthData[name] || healthData[host];
      if (mHealth) {
        daemonRunning = !!mHealth.daemon_running;
        heartbeatCount = (mHealth.heartbeat_count as number) || 0;
        if (mHealth.last_check) {
          const checkEpoch = Math.floor(new Date(mHealth.last_check as string).getTime() / 1000);
          lastHeartbeatSAgo = Math.floor(Date.now() / 1000) - checkEpoch;
        }
      }
    }
  } catch {
    // ignore health read errors
  }
  return { daemonRunning, heartbeatCount, lastHeartbeatSAgo };
}

export function buildEnrichedMachineHealth(
  machine: Record<string, unknown>,
  agents: MachineHealthAgentLike[],
  healthFile: string,
): EnrichedMachineInfo {
  const name = (machine.name as string) || "";
  const host = (machine.host as string) || "";
  const matching = agents.filter((a) => a.machine === name || a.machine === host);
  const persisted = readPersistedHealth(healthFile, name, host);
  let heartbeatCount = persisted.heartbeatCount;
  let lastHeartbeatSAgo = persisted.lastHeartbeatSAgo;
  if (matching.length > 0) {
    heartbeatCount = matching.length;
    const minAge = Math.min(...matching.map((a) => a.heartbeat_age_s));
    if (minAge < lastHeartbeatSAgo) lastHeartbeatSAgo = minAge;
  }
  const status: EnrichedMachineInfo["status"] =
    lastHeartbeatSAgo < 60
      ? "online"
      : lastHeartbeatSAgo < 300 || persisted.daemonRunning
        ? "degraded"
        : "offline";
  return {
    name,
    host,
    role: (machine.role as string) || "worker",
    max_workers: (machine.max_workers as number) || 4,
    active_workers: matching.length,
    registered_at: (machine.registered_at as string) || "",
    ssh_user: (machine.ssh_user as string) || undefined,
    shipwright_path: (machine.shipwright_path as string) || undefined,
    status,
    health: {
      daemon_running: persisted.daemonRunning,
      heartbeat_count: heartbeatCount,
      last_heartbeat_s_ago: lastHeartbeatSAgo,
    },
  };
}
