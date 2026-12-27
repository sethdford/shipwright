import type { RunEvent } from "../../../shared/kernel/run-history";
import type { DaemonStateSnapshot } from "../domain/status-types";

/** What `shipwright dashboard` reads to answer for this computer. */
export interface DashboardSources {
  runEvents(): Promise<readonly RunEvent[]>;
  readDaemonState(): Promise<DaemonStateSnapshot | null>;
}
