import { unlinkSync } from "node:fs";
import type { RunPulse, RunPulsePort } from "../../contexts/delivery";
import { heartbeatFile, writeHeartbeat } from "../../contexts/observability";
import type { WorkspaceStore } from "../../shared/kernel/ports";

/** The heartbeats of the runs in this process. */
const beating = new Set<string>();

/**
 * A run that is stopped by a signal has not stalled, so its heartbeat goes with it. One that hangs
 * or is killed outright leaves its last heartbeat, which `stall-detector` then reports.
 */
export const allRunPulses = {
  killAll(): void {
    for (const file of beating) {
      try {
        unlinkSync(file);
      } catch {
        // It is gone already.
      }
    }
    beating.clear();
  },
};

/** Keeps the heartbeat of a run, for `heartbeat`, `status`, `stall-detector` and the dashboard. */
export class HeartbeatRunPulse implements RunPulsePort {
  constructor(
    private readonly ws: WorkspaceStore,
    private readonly now: () => Date = () => new Date(),
    private readonly pid: number = process.pid,
  ) {}

  async beat({ runId, issue, stage }: RunPulse): Promise<void> {
    beating.add(heartbeatFile(this.ws, runId));
    const issueNumber = Number(issue.replace(/^#/, "")) || null;
    const about = { pid: this.pid, issue: issueNumber, stage, iteration: null };
    const activity = `Working on ${stage}`;
    await writeHeartbeat(this.ws, runId, { ...about, activity }, this.now().toISOString());
  }

  async end(runId: string): Promise<void> {
    const file = heartbeatFile(this.ws, runId);
    beating.delete(file);
    if (await this.ws.exists(file)) await this.ws.remove(file);
  }
}
