import type { ZodType } from "zod";
import type { ReceiptKeyring } from "./receipt-seal";
import type { Result } from "./result";
import type { RunEvent } from "./run-history";

// ── Errors from external systems ─────────────────────────────────────────────
// Classified so callers decide retry/backoff on `kind`, never by matching message text.
export type AdapterErrorKind = "not_found" | "auth" | "transient" | "failed";
export interface AdapterError {
  readonly kind: AdapterErrorKind;
  readonly message: string;
}

// ── Processes ────────────────────────────────────────────────────────────────
export interface ProcessRequest {
  readonly argv: readonly string[];
  readonly cwd?: string;
  /** Replaces the child environment entirely. Omit to inherit the parent's environment. When replacing, pass PATH explicitly. */
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: string;
  readonly timeoutMs?: number;
  /** Called with each stdout/stderr chunk as it arrives, for live logs. The result still holds all output. */
  readonly onOutput?: (chunk: string) => void;
  /** Aborting it stops the child's process group (SIGTERM, then SIGKILL) like a timeout does. */
  readonly abort?: AbortSignal;
}
/** Check `timedOut` before `exitCode`: a timed-out child may still report 0. */
export interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}
export interface ProcessRunner {
  /** Throws if the program cannot be started (for example, it is not installed). */
  run(request: ProcessRequest): Promise<ProcessResult>;
}

// ── Locations (rule F8: always injected, never read from the real machine in tests) ─
export interface Paths {
  readonly home: string;
  readonly stateDir: string;
  /** tmux socket *name* for `tmux -L`, not a filesystem path. */
  readonly tmuxSocketName: string;
}

// ── Events ───────────────────────────────────────────────────────────────────
export interface EventRecord {
  readonly runId: string;
  readonly type: string;
  readonly at: string;
  readonly data: Readonly<Record<string, unknown>>;
}
/**
 * Transitional (ADR-0005): no production callers. Its synchronous API cannot be implemented on
 * Postgres, so `RunJournal` absorbs it in Wave 1 and it is never given a Postgres adapter.
 */
export interface EventLog {
  append(event: EventRecord): void;
  /** Events for one run, oldest first. */
  list(runId: string): readonly EventRecord[];
}

// ── Terminal (tmux) ──────────────────────────────────────────────────────────
export interface Terminal {
  /** An existing session with the same name is `failed` (never adopted). */
  newSession(name: string, cwd: string): Promise<Result<void, AdapterError>>;
  /** No server running is not an error: it yields an empty list. */
  listSessions(): Promise<Result<readonly string[], AdapterError>>;
  /** Idempotent: an absent session or server is ok. */
  killSession(name: string): Promise<Result<void, AdapterError>>;
}

// ── Version control and issues ───────────────────────────────────────────────
export interface Vcs {
  headSha(cwd: string): Promise<Result<string, AdapterError>>;
  /** Detached HEAD yields "HEAD". */
  currentBranch(cwd: string): Promise<Result<string, AdapterError>>;
}
export interface Issue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: "open" | "closed";
  readonly author: string;
  readonly labels: readonly string[];
}
export interface IssueTracker {
  getIssue(number: number): Promise<Result<Issue, AdapterError>>;
}

// ── Files (read-only; commands take this port, adapters implement it) ────────
/** Reads a text file. Command code uses this port; only adapters touch the filesystem (F5). */
export interface FileReader {
  readText(path: string): Promise<Result<string, AdapterError>>;
}

// ── Agent runtime (rule F6: implemented only in src/adapters/agent) ──────────
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export type AgentFailureKind =
  | "refusal"
  | "max_turns"
  | "budget"
  | "schema"
  | "truncated"
  | "timeout"
  | "aborted"
  | "transient"
  | "auth"
  /** A Claude session/usage window limit ("5-hour limit reached – resets …"): wait, then retry. */
  | "usage_limit"
  | "execution";

/** What one agent call consumed; callers write it to the run ledger (spec §5). */
export interface AgentUsage {
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly durationMs: number;
}

export interface AgentFailure {
  readonly kind: AgentFailureKind;
  readonly message: string;
  readonly usage: AgentUsage;
  /** Present when a session was created, so max_turns/budget failures can be resumed. */
  readonly sessionId?: string;
}

export interface DecideRequest<T> {
  /** Trusted instructions written by Shipwright. Becomes the system prompt. */
  readonly instructions: string;
  /** Untrusted input (issue text, PR bodies). Passed only as data. */
  readonly data: string;
  readonly schema: ZodType<T>;
  readonly model: string;
  readonly effort: Effort;
  readonly maxBudgetUsd: number;
  readonly timeoutMs: number;
}
export interface Decision<T> {
  readonly value: T;
  readonly usage: AgentUsage;
}

export interface TaskSpec {
  /** Trusted instructions written by Shipwright. */
  readonly prompt: string;
  /** Untrusted input (issue text, PR bodies); appended to the prompt as inert data. */
  readonly data?: string;
  readonly cwd: string;
  /**
   * A git ref to read the project memory (CLAUDE.md, AGENTS.md, .claude/rules) from. A review or audit stage sets
   * the base branch, so a builder's edits cannot steer it (#8673). Unset: the working tree (the build stage).
   */
  readonly memoryRef?: string;
  readonly model: string;
  readonly effort: Effort;
  /** Tools auto-approved for this task; everything else is denied. */
  readonly allowedTools: readonly string[];
  readonly maxTurns: number;
  readonly maxBudgetUsd: number;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  /** Resumes an existing builder session ID (Probe-and-Resume, arXiv:2610.21088). */
  readonly resumeSessionId?: string;
}
export interface TaskOutcome {
  readonly summary: string;
  readonly usage: AgentUsage;
  readonly turns: number;
  readonly sessionId: string;
  /** Tool calls the permission policy refused, one line each. */
  readonly denied?: readonly string[];
}

export interface AgentRunner {
  decide<T>(request: DecideRequest<T>): Promise<Result<Decision<T>, AgentFailure>>;
  runTask(spec: TaskSpec): Promise<Result<TaskOutcome, AgentFailure>>;
}

/** Generic F5-compliant workspace/state I/O and argv process runner port for CLI use cases. */
export interface WorkspaceStore {
  readonly home: string;
  readonly cwd: string;
  /** Root directory of the installed Shipwright package (resolved by the adapter). */
  readonly packageRoot?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Seals receipts and checks who sealed them. Without it, no receipt verifies (ADR-0044). */
  readonly receiptKeys?: ReceiptKeyring;
  /** What happened in Shipwright's runs, oldest first. */
  runEvents(): Promise<readonly RunEvent[]>;
  readText(path: string): Promise<string | null>;
  writeText(path: string, content: string, mode?: number): Promise<void>;
  exists(path: string): Promise<boolean>;
  listDir(dir: string): Promise<readonly string[]>;
  remove(path: string): Promise<void>;
  run(
    argv: readonly string[],
    opts?: { readonly cwd?: string; readonly stdin?: string; readonly timeoutMs?: number },
  ): Promise<ProcessResult>;
  spawnDetached?(
    argv: readonly string[],
    opts?: {
      readonly cwd?: string;
      readonly logPath?: string;
      readonly env?: Readonly<Record<string, string | undefined>>;
    },
  ): Promise<number>;
}
