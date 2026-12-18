/** Port definitions for `shipwright remote`. */
import type { MachineEntry } from "./domain/remote";

export interface RemoteIO {
  out(text: string): void;
  err(text: string): void;
}

export interface RemoteDeployResult {
  readonly ok: boolean;
  readonly failedStep?: "mkdir" | "rsync";
  readonly installWarn: boolean;
  readonly verifiedVersion: string | null;
}

export interface RemotePort {
  machinesFilePath(): string;
  readMachinesRaw(): string | null;
  writeMachinesRaw(serializedJson: string): void;
  localFileExists(path: string): boolean;
  sshCheckConnectivity(host: string, sshUser: string | null): Promise<boolean>;
  sshCheckShipwright(
    host: string,
    sshUser: string | null,
    swPath: string,
  ): Promise<"found" | "missing" | "error">;
  stopDaemonOnMachine(machine: MachineEntry): Promise<boolean>;
  probeMachineHealth(machine: MachineEntry): Promise<string>;
  deployToRemote(machine: MachineEntry): Promise<RemoteDeployResult>;
  nowIso(): string;
  nowDisplay(): string;
  recordEvent(type: string, details: Readonly<Record<string, string>>): Promise<void>;
}
