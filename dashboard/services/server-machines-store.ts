/** File-backed machines, join tokens, and worker credentials store for dashboard/server.ts. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MachineInfo, MachinesFileData, ServerJoinTokenRecord } from "../types/server.js";
import type { WorkerCredentialRecord } from "./auth-flow.js";
import type { AgentInfo } from "./fleet-readers.js";
import { buildEnrichedMachineHealth } from "./machine-health.js";

function writeAtomic(filePath: string, dir: string, payload: unknown, mode?: number): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload, null, 2), mode ? { encoding: "utf-8", mode } : "utf-8");
  renameSync(tmp, filePath);
}

function readJsonArray<T>(filePath: string): T[] {
  try {
    if (!existsSync(filePath)) return [];
    const parsed = JSON.parse(readFileSync(filePath, "utf-8"));
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function readMachinesJson(filePath: string): MachinesFileData {
  try {
    if (!existsSync(filePath)) return { machines: [] };
    const data = JSON.parse(readFileSync(filePath, "utf-8"));
    return { machines: data.machines || [] };
  } catch {
    return { machines: [] };
  }
}

export interface MachinesStore {
  readonly joinTokensFile: string;
  readonly machineHealthFile: string;
  readJoinTokensFile(): ServerJoinTokenRecord[];
  writeJoinTokensFile(tokens: ServerJoinTokenRecord[]): void;
  readWorkerCredentialsFile(): WorkerCredentialRecord[];
  appendWorkerCredential(record: WorkerCredentialRecord): void;
  readMachinesFile(): MachinesFileData;
  writeMachinesFile(data: MachinesFileData): void;
  enrichMachineHealth(machine: Record<string, unknown>, agents: AgentInfo[]): MachineInfo;
  getMachines(agents: AgentInfo[]): MachineInfo[];
}

export function createMachinesStore(home: string): MachinesStore {
  const dir = join(home, ".shipwright");
  const machinesFile = join(dir, "machines.json");
  const joinTokensFile = join(dir, "join-tokens.json");
  const workerCredsFile = join(dir, "worker-credentials.json");
  const machineHealthFile = join(dir, "machine-health.json");
  const readWorkerCredentialsFile = () => readJsonArray<WorkerCredentialRecord>(workerCredsFile);
  const enrichMachineHealth = (machine: Record<string, unknown>, agents: AgentInfo[]) =>
    buildEnrichedMachineHealth(machine, agents, machineHealthFile);

  return {
    joinTokensFile,
    machineHealthFile,
    readJoinTokensFile: () => readJsonArray<ServerJoinTokenRecord>(joinTokensFile),
    writeJoinTokensFile: (tokens) => writeAtomic(joinTokensFile, dir, tokens, 0o600),
    readWorkerCredentialsFile,
    appendWorkerCredential: (record) => {
      const records = readWorkerCredentialsFile();
      records.push(record);
      writeAtomic(workerCredsFile, dir, records, 0o600);
    },
    readMachinesFile: () => readMachinesJson(machinesFile),
    writeMachinesFile: (data) => writeAtomic(machinesFile, dir, data),
    enrichMachineHealth,
    getMachines: (agents) => {
      const data = readMachinesJson(machinesFile);
      return data.machines.length === 0 ? [] : data.machines.map((m) => enrichMachineHealth(m, agents));
    },
  };
}
