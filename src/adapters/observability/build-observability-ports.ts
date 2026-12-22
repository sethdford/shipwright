import type { ObservabilityPorts } from "../../contexts/observability";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { RunHistoryReader } from "../state/run-history-reader";
import { FsActivityStore } from "./fs-activity-store";
import { FsDoraStore } from "./fs-dora-store";
import { FsLogsStore } from "./fs-logs-store";
import { FsOtelStore } from "./fs-otel-store";
import { FsStatusReader } from "./fs-status-reader";
import { FsTraceStore } from "./fs-trace-store";
import { FsVitalsStore } from "./fs-vitals-store";
import { TmuxPsStore } from "./tmux-ps-store";

/** Builds filesystem and subprocess adapters for observability commands (`activity`, `dora`, `logs`, `otel`, `ps`, `status`, `trace`, `vitals`). */
export function buildObservabilityPorts(
  env: Readonly<Record<string, string | undefined>>,
  repoDir: string,
): ObservabilityPorts {
  const { home, stateDir } = resolvePaths(env);
  const runner = new BunProcessRunner();
  const history = new RunHistoryReader(home, stateDir, env.EVENTS_FILE);
  return {
    activity: new FsActivityStore(home, stateDir),
    dora: new FsDoraStore(home, stateDir),
    logs: new FsLogsStore(runner, home),
    ps: new TmuxPsStore(runner),
    status: new FsStatusReader(runner, home, history),
    vitals: new FsVitalsStore(runner, home, repoDir, env.PIPELINE_STATE, undefined, history),
    trace: new FsTraceStore(runner, history, env),
    otel: new FsOtelStore(runner, history, env),
  };
}
