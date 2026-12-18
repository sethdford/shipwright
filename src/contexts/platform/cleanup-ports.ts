/** Ports for `shipwright cleanup` (F2 — application depends on ports only). */

export interface CleanupWindow {
  readonly target: string;
  readonly name: string;
}

export interface CleanupDirEntry {
  readonly name: string;
  readonly path: string;
  readonly count: number;
}

export interface CleanupArtifactsInfo {
  readonly exists: boolean;
  readonly fileCount: number;
  readonly sizeHuman: string;
}

export interface CleanupCheckpointsInfo {
  readonly exists: boolean;
  readonly fileCount: number;
}

export interface CleanupHeartbeatEntry {
  readonly name: string;
  readonly path: string;
  readonly ageSeconds: number;
}

export interface CleanupBranchesInfo {
  readonly inGitRepo: boolean;
  readonly orphaned: readonly string[];
}

export interface CleanupPort {
  listClaudeWindows(): Promise<readonly CleanupWindow[]>;
  killWindow(target: string): Promise<boolean>;
  listTeamDirs(): Promise<readonly CleanupDirEntry[] | null>;
  listTaskDirs(): Promise<readonly CleanupDirEntry[] | null>;
  removeDir(dirPath: string): Promise<boolean>;
  inspectArtifacts(): Promise<CleanupArtifactsInfo>;
  clearArtifacts(): Promise<boolean>;
  inspectCheckpoints(): Promise<CleanupCheckpointsInfo>;
  removeCheckpoints(): Promise<boolean>;
  readPipelineState(): Promise<string | null>;
  removePipelineState(): Promise<boolean>;
  heartbeatStaleSeconds(): Promise<number>;
  listStaleHeartbeats(staleThresholdSec: number): Promise<readonly CleanupHeartbeatEntry[] | null>;
  removeFile(filePath: string): Promise<boolean>;
  listOrphanedBranches(): Promise<CleanupBranchesInfo>;
  deleteBranch(branch: string): Promise<boolean>;
}
