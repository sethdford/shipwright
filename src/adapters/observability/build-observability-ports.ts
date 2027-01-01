import type { ObservabilityPorts } from "../../contexts/observability";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { RunHistoryReader } from "../state/run-history-reader";
import { FsDoraStore } from "./fs-dora-store";
import { FsLogsStore } from "./fs-logs-store";
import { FsStatusReader } from "./fs-status-reader";
import { FsVitalsStore } from "./fs-vitals-store";
import { TmuxPsStore } from "./tmux-ps-store";

/** Builds filesystem and subprocess adapters for observability commands (`dora`, `logs`, `ps`, `status`, `vitals`). */
export function buildObservabilityPorts(
  env: Readonly<Record<string, string | undefined>>,
  repoDir: string,
): ObservabilityPorts {
  const { home, stateDir } = resolvePaths(env);
  const runner = new BunProcessRunner();
  const history = RunHistoryReader.fromEnv(env);
  return {
    dora: new FsDoraStore(history),
    logs: new FsLogsStore(runner, home),
    ps: new TmuxPsStore(runner),
    status: new FsStatusReader(runner, home, history, undefined, stateDir),
    vitals: new FsVitalsStore(home, repoDir, env.PIPELINE_STATE, undefined, history),
  };
}
