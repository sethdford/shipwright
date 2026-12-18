/** Port interface for `shipwright reaper` (automatic tmux pane cleanup). */
import type { TmuxPaneRow, TmuxWindowRow } from "./domain/reaper";

export interface PidLockResult {
  readonly acquired: boolean;
  readonly existingPid?: number;
  readonly pidFile: string;
}

export interface ReaperPort {
  readonly listPanes: () => Promise<readonly TmuxPaneRow[]>;
  readonly listWindows: () => Promise<readonly TmuxWindowRow[]>;
  readonly killPane: (paneId: string) => Promise<boolean>;
  readonly killWindow: (target: string) => Promise<boolean>;
  readonly listTeamDirs: () => readonly string[];
  readonly hasTaskDir: (teamName: string) => boolean;
  readonly removeTeamDir: (teamName: string) => boolean;
  readonly removeTaskDir: (teamName: string) => boolean;
  readonly appendLog: (logFile: string, message: string) => void;
  readonly acquirePidLock: () => PidLockResult;
  readonly releasePidLock: () => void;
  readonly currentPid: () => number;
  readonly nowTimeStr: () => string;
  readonly sleepMs: (ms: number) => Promise<void>;
  readonly emitEvent: (type: string, data: Readonly<Record<string, unknown>>) => Promise<void>;
}
