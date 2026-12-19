/** File-backed developer registry and invite token store for dashboard/server.ts. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConnectedDeveloper, InviteTokenRecord, TeamState } from "../types/server.js";
import { lookupConstantTime } from "./auth-flow.js";
import { releaseStaleClaims } from "./claims.js";

function presenceStatus(lastHeartbeat: number): "online" | "idle" | "offline" {
  const age = Date.now() - lastHeartbeat;
  if (age < 30_000) return "online";
  if (age < 120_000) return "idle";
  return "offline";
}

function loadDevelopers(filePath: string, registry: Map<string, ConnectedDeveloper>): void {
  try {
    if (!existsSync(filePath)) return;
    const data = JSON.parse(readFileSync(filePath, "utf-8"));
    if (!Array.isArray(data)) return;
    for (const dev of data) {
      registry.set(`${dev.developer_id}@${dev.machine_name}`, dev);
    }
  } catch {
    /* start fresh */
  }
}

function writeJsonAtomic(filePath: string, dir: string, data: unknown, mode?: number): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), mode ? { mode } : undefined);
  renameSync(tmp, filePath);
}

function loadInvites(filePath: string, map: Map<string, InviteTokenRecord>): void {
  try {
    if (!existsSync(filePath)) return;
    const data = JSON.parse(readFileSync(filePath, "utf-8"));
    if (!Array.isArray(data)) return;
    const now = Date.now();
    for (const t of data) {
      if (new Date(t.expires_at).getTime() > now) map.set(t.token, t);
    }
  } catch {
    /* start fresh */
  }
}

function buildTeamState(registry: Map<string, ConnectedDeveloper>): TeamState {
  const developers = Array.from(registry.values()).filter(
    (d) => Date.now() - d.last_heartbeat < 86_400_000,
  );
  const online = developers.filter((d) => presenceStatus(d.last_heartbeat) === "online");
  return {
    developers: developers.map((d) => ({ ...d, _presence: presenceStatus(d.last_heartbeat) })),
    total_online: online.length,
    total_active_pipelines: developers.reduce((sum, d) => sum + d.active_jobs.length, 0),
    total_queued: developers.reduce((sum, d) => sum + d.queued.length, 0),
  };
}

function reapStaleDeveloperClaims(registry: Map<string, ConnectedDeveloper>): void {
  try {
    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
    for (const [, dev] of registry) {
      if (dev.last_heartbeat < twoHoursAgo && dev.last_heartbeat > 0) {
        try { releaseStaleClaims(dev.machine_name); } catch { /* non-fatal */ }
      }
    }
  } catch {
    /* non-fatal */
  }
}

function pruneExpiredInvites(map: Map<string, InviteTokenRecord>, save: () => void): void {
  try {
    const now = Date.now();
    let removed = 0;
    for (const [key, entry] of map) {
      if (new Date(entry.expires_at).getTime() < now) {
        map.delete(key);
        removed++;
      }
    }
    if (removed > 0) save();
  } catch {
    /* non-fatal */
  }
}

export interface TeamStore {
  readonly teamEventsFile: string;
  readonly developerRegistry: Map<string, ConnectedDeveloper>;
  readonly inviteTokens: Map<string, InviteTokenRecord>;
  loadDeveloperRegistry(): void;
  saveDeveloperRegistry(): void;
  getTeamState(): TeamState;
  loadInviteTokens(): void;
  saveInviteTokens(): void;
  lookupLiveInvite(token: string): InviteTokenRecord | undefined;
  lookupInviteRaw(token: string): InviteTokenRecord | undefined;
  cleanupExpiredInvites(): void;
  reapStaleClaims(): void;
}

export function createTeamStore(home: string): TeamStore {
  const dir = join(home, ".shipwright");
  const devFile = join(dir, "developer-registry.json");
  const inviteFile = join(dir, "invite-tokens.json");
  const teamEventsFile = join(dir, "team-events.jsonl");
  const developerRegistry = new Map<string, ConnectedDeveloper>();
  const inviteTokens = new Map<string, InviteTokenRecord>();
  const saveInvites = () => writeJsonAtomic(inviteFile, dir, Array.from(inviteTokens.values()), 0o600);

  return {
    teamEventsFile,
    developerRegistry,
    inviteTokens,
    loadDeveloperRegistry: () => loadDevelopers(devFile, developerRegistry),
    saveDeveloperRegistry: () => writeJsonAtomic(devFile, dir, Array.from(developerRegistry.values())),
    getTeamState: () => buildTeamState(developerRegistry),
    loadInviteTokens: () => loadInvites(inviteFile, inviteTokens),
    saveInviteTokens: saveInvites,
    lookupLiveInvite: (token) => {
      const hit = lookupConstantTime(inviteTokens, token);
      if (!hit) return undefined;
      const [key, entry] = hit;
      if (new Date(entry.expires_at).getTime() < Date.now()) {
        inviteTokens.delete(key);
        saveInvites();
        return undefined;
      }
      return entry;
    },
    lookupInviteRaw: (token) => lookupConstantTime(inviteTokens, token)?.[1],
    cleanupExpiredInvites: () => pruneExpiredInvites(inviteTokens, saveInvites),
    reapStaleClaims: () => reapStaleDeveloperClaims(developerRegistry),
  };
}
