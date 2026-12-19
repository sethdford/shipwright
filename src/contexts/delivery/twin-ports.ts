/** Port for executing an ephemeral production-twin sandbox & live traffic replay (F2). */
import type { ReplayOutcome, TwinManifest } from "./domain/twin-env";

export interface TwinReplayExecution {
  readonly outcomes: readonly ReplayOutcome[];
  readonly postgresReachable?: boolean;
}

export interface TwinRuntimePort {
  executeReplay(manifest: TwinManifest): Promise<TwinReplayExecution>;
}
