import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { OrchestrationFsPort } from "./fix-ports";

export interface FleetTmuxPort {
  hasTmux(): Promise<boolean>;
  hasSession(sessionName: string): Promise<boolean>;
  newSession(sessionName: string, command: string): Promise<Result<void, AdapterError>>;
  sendInterrupt(sessionName: string): Promise<void>;
  killSession(sessionName: string): Promise<void>;
}

export interface FleetPorts {
  readonly durability: Durability;
  readonly fs: OrchestrationFsPort;
  readonly tmux: FleetTmuxPort;
  readonly runDiscover: (args: readonly string[]) => Promise<number>;
  readonly now: () => number;
  readonly cwd: string;
  readonly fleetDir: string;
  readonly eventsPath: string;
  readonly scriptDir: string;
  readonly version: string;
}
