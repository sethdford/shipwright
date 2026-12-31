/** Ports for the `learning` context (`shipwright memory`). */
import type { AdapterError, AgentRunner } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { GlobalMemorySnapshot, ProjectPatterns, RepoMemorySnapshot } from "./domain/memory";
import type { FactoryLesson } from "./domain/postmortem-memory";
import type { LessonRecord } from "./domain/run-lessons";

export interface RepoIdentity {
  readonly repoHash: string;
  readonly repoName: string;
}

export interface CaptureInputs {
  readonly stateText: string;
  readonly testLogText: string;
  readonly reviewText: string;
  readonly errorLogLines: readonly string[];
}

export interface MemoryCliPort {
  readonly agent: Pick<AgentRunner, "decide">;
  repoIdentity(): Promise<RepoIdentity>;
  loadRepoMemory(identity: RepoIdentity): Promise<RepoMemorySnapshot>;
  saveRepoMemory(snapshot: RepoMemorySnapshot): Promise<Result<void, AdapterError>>;
  clearRepoMemory(repoHash: string): Promise<Result<void, AdapterError>>;
  loadGlobalMemory(): Promise<GlobalMemorySnapshot>;
  saveGlobalMemory(snapshot: GlobalMemorySnapshot): Promise<Result<void, AdapterError>>;
  detectProjectPatterns(): Promise<ProjectPatterns>;
  /** Fails, one line per path, if the state file or the artifacts folder cannot be read. */
  readCaptureInputs(
    stateFile: string,
    artifactsDir: string,
  ): Promise<Result<CaptureInputs, AdapterError>>;
  readTextFile(path: string): Promise<Result<string, AdapterError>>;
  listFactoryLessons(): Promise<readonly FactoryLesson[]>;
  /** The log behind the lessons from runs in this repository (ADR-0048). */
  runLessonRecords(): Promise<readonly LessonRecord[]>;
  now(): Date;
}
