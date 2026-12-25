import type { AdapterError, AgentRunner, ProcessResult } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { TriageIssue } from "./domain/triage";

/**
 * The repository the acceptance tests live in. Paths are repository-relative; the adapter
 * refuses anything outside the root.
 */
export interface AcceptanceWorkspace {
  readText(path: string): Promise<Result<string, AdapterError>>;
  /** Creates parent directories. */
  writeText(path: string, text: string): Promise<Result<void, AdapterError>>;
  /** True when the path exists in the working tree (tracked or not). */
  exists(path: string): Promise<boolean>;
  /** True for a file, false for a directory or a missing path. */
  isFile(path: string): Promise<boolean>;
  headCommit(): Promise<Result<string, AdapterError>>;
  /** The blob id of `path` at `commit`, or null when the commit does not have it. */
  blobAt(commit: string, path: string): Promise<Result<string | null, AdapterError>>;
  /** The blob id the working-tree file would have (`git hash-object`). */
  worktreeBlob(path: string): Promise<Result<string, AdapterError>>;
  /** `git diff -M <commit>` of the working tree, as unified diff text. */
  diffSince(commit: string): Promise<Result<string, AdapterError>>;
  /** Puts the file back exactly as `commit` has it. */
  restore(commit: string, path: string): Promise<Result<void, AdapterError>>;
}

/** Runs one test argv with no credentials in the environment (scripts/lib/test-gate-env.sh). */
export interface TestExecutor {
  run(argv: readonly string[], timeoutMs: number): Promise<ProcessResult>;
}

/** Reads and writes the pipeline's artifacts (absolute paths outside the agent's view of the repo). */
export interface ArtifactStore {
  read(path: string): Promise<Result<string, AdapterError>>;
  write(path: string, text: string): Promise<Result<void, AdapterError>>;
}

/** Port for `shipwright decompose` DAG planning, file reading, and durable schedule/event storage. */
export interface DecomposePort {
  isOffline(): boolean;
  readFile(path: string): Promise<Result<string, AdapterError>>;
  /** Refused when the text looks like an attempt to steer an agent. */
  readIssue(
    issueNumber: number,
  ): Promise<Result<{ readonly title: string; readonly body: string }, AdapterError>>;
  /** The names of the files of the repository in `folder` (default: here), or none outside of one. */
  repoFiles(folder?: string): Promise<readonly string[]>;
  readonly agent: Pick<AgentRunner, "decide">;
  /** Keeps the subtasks where the pipeline's plan stage looks for them. */
  savePlan(analysis: {
    readonly issue_number: number;
    readonly subtasks: readonly unknown[];
  }): Promise<Result<void, AdapterError>>;
  saveSchedule(
    issue: string,
    waves: {
      readonly total_tasks: number;
      readonly max_wave: number;
      readonly waves: readonly unknown[];
    },
  ): Promise<Result<string, AdapterError>>;
  recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
}

/** Port for `shipwright triage` issue lookup, fenced labeling, optional recruit interop, and events. */
export interface TriagePort {
  readonly agent: Pick<AgentRunner, "decide">;
  /** Why no model may read this issue. Null when it may. */
  refusal(issue: TriageIssue): string | null;
  /** Returns null when GitHub CLI access is enabled and available, or an explanation string otherwise. */
  unavailableReason(): string | null;
  viewIssue(issue: string): Promise<
    Result<
      {
        readonly number: string;
        readonly title: string;
        readonly body: string;
        readonly labels: readonly string[];
      },
      AdapterError
    >
  >;
  listOpenIssues(
    limit: number,
    unlabeledOnly?: boolean,
  ): Promise<
    Result<
      readonly {
        readonly number: string;
        readonly title: string;
        readonly body: string;
        readonly labels: readonly string[];
      }[],
      AdapterError
    >
  >;
  addLabels(issue: string, labels: readonly string[]): Promise<Result<void, AdapterError>>;
  recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
}
