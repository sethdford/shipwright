import type { ObservabilityPorts } from "../../contexts/observability";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { FsLogsStore } from "./fs-logs-store";
import { FsStatusReader } from "./fs-status-reader";
import { FsVitalsStore } from "./fs-vitals-store";

/** Builds filesystem and subprocess adapters for observability commands (`logs`, `status`, `vitals`). */
export function buildObservabilityPorts(
  env: Readonly<Record<string, string | undefined>>,
  repoDir: string,
): ObservabilityPorts {
  const { home } = resolvePaths(env);
  const runner = new BunProcessRunner();
  return {
    logs: new FsLogsStore(runner, home),
    status: new FsStatusReader(runner, home),
    vitals: new FsVitalsStore(runner, home, repoDir, env.PIPELINE_STATE),
  };
}
