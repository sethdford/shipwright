import type { IssueRef } from "./api";
// Process-tree intervention and emergency brake response shapes shared across the client.

export interface TreeSignal {
  pid: number;
  signalled: number[];
  failed: Array<{ pid: number; error: string }>;
  refused?: string;
  killed?: number[];
  /** Stop only: processes that left the run's tree could not be traced. */
  untraced?: string;
  /** Pause only: the run was already paused before this call. */
  wasPaused?: boolean;
  /** Stop only: processes an earlier run of the issue left paused, continued (they now run on their own). */
  continued?: number[];
}

export interface BrakeResult {
  paused: number;
  running: number;
  queued: number;
  jobs: Array<TreeSignal & { issue: IssueRef }>;
}
