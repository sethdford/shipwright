import { err, ok, type Result } from "../../../shared/kernel/result";

/** Storage scope for ledger reads so policies explicitly distinguish local vs shared history. */
export type LedgerScope = "local" | "shared";

/** Shipwright deployment mode recorded in the `run_started` header. */
export type LedgerMode = "M1" | "M2" | "M3";

/** Allowed typed ledger event kinds (W2-08, #8596). */
export const LEDGER_ENTRY_TYPES = [
  "run_started",
  "agent_call",
  "decision",
  "iteration",
  "outcome",
  "tool_call",
  "handoff",
  "fence_violation",
] as const;

export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];

export interface PolicyVersions {
  readonly routing: string;
  readonly classifier: string;
  readonly progress: string;
}

export interface RunStartedPayload {
  readonly repo: string;
  readonly issue: number | null;
  readonly template: string;
  readonly machine: string;
  readonly mode: LedgerMode;
  readonly policyVersions: PolicyVersions;
}

export interface AgentCallPayload {
  readonly stage: string;
  readonly model: string;
  readonly effort?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly costUsd?: number;
  readonly durationMs?: number;
}

export interface DecisionPayload {
  readonly policy: string;
  readonly policyVersion: string;
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly output: Readonly<Record<string, unknown>>;
}

export interface IterationPayload {
  readonly iteration: number;
  readonly testsPassed: boolean;
  readonly diffLines?: number;
  readonly verdict?: string;
}

export interface OutcomePayload {
  readonly status: string;
  readonly prNumber?: number | null;
  readonly durationSec?: number;
  readonly costUsd?: number;
  readonly reason?: string;
}

/** Stores SHA-256 hash of canonical tool arguments, never raw arguments (W2-08). */
export interface ToolCallPayload {
  readonly tool: string;
  readonly argsHash: string;
  readonly ok: boolean;
  readonly durationMs?: number;
}

export interface HandoffPayload {
  readonly fromStage: string;
  readonly toStage: string;
  readonly patchSha256?: string;
}

export interface FenceViolationPayload {
  readonly rule: string;
  readonly detail: string;
}

/** Journal-shaped typed ledger row matching `JournalEntry` in `shared/kernel/durability.ts`. */
export interface LedgerEntry {
  readonly runId: string;
  readonly seq: number;
  readonly type: LedgerEntryType;
  readonly at: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface LedgerReadResult {
  readonly scope: LedgerScope;
  readonly runId: string;
  readonly entries: readonly LedgerEntry[];
}

export interface RunIndexQuery {
  readonly issue?: number;
  readonly since?: string;
  readonly limit?: number;
}

export interface RunSummary {
  readonly runId: string;
  readonly scope: LedgerScope;
  readonly date: string;
  readonly startedAt: string;
  readonly repo: string | null;
  readonly issue: number | null;
  readonly template: string | null;
  readonly mode: LedgerMode | null;
  readonly outcomeStatus: string | null;
  readonly entryCount: number;
}

export interface LedgerValidationError {
  readonly kind: "invalid_run_id" | "invalid_date" | "invalid_entry_type";
  readonly message: string;
}

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ISO_DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})T/;
// HH:MM[:SS[.fraction]]
const ISO_CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d(:([0-5]\d|60)([.,]\d+)?)?$/;
// Z, ±HH, ±HHMM or ±HH:MM
const ISO_OFFSET_RE = /^(Z|[+-]([01]\d|2[0-3])(:?[0-5]\d)?)$/;
const LEDGER_TYPE_SET: ReadonlySet<string> = new Set(LEDGER_ENTRY_TYPES);

/**
 * Validates a run identifier across all ledger ports and adapters.
 * Rejects empty strings, path traversal (`..`, `/`, `\`), and overly long IDs.
 */
export function validateRunId(runId: string): Result<string, LedgerValidationError> {
  if (!runId || runId.includes("..") || runId.includes("/") || runId.includes("\\")) {
    return err({
      kind: "invalid_run_id",
      message: `Invalid runId "${runId}": path separators and traversal segments are forbidden`,
    });
  }
  if (!RUN_ID_RE.test(runId)) {
    return err({
      kind: "invalid_run_id",
      message: `Invalid runId "${runId}": must match ${RUN_ID_RE.source}`,
    });
  }
  return ok(runId);
}

/** Returns whether `value` is a supported W2-08 ledger entry type. */
export function isLedgerEntryType(value: string): value is LedgerEntryType {
  return LEDGER_TYPE_SET.has(value);
}

/** Extracts the `YYYY-MM-DD` UTC partition key from an ISO-8601 timestamp. */
export function ledgerDatePartition(atIso: string): Result<string, LedgerValidationError> {
  const m = ISO_DATE_PREFIX_RE.exec(atIso);
  if (!m?.[1]) {
    return err({
      kind: "invalid_date",
      message: `Invalid ISO timestamp "${atIso}": expected YYYY-MM-DDT...`,
    });
  }
  const [y, mo, d] = m[1].split("-").map(Number);
  // Not Date.UTC, which reads the years 0-99 as 1900-1999.
  const dt = new Date(0);
  dt.setUTCFullYear(y ?? 0, (mo ?? 1) - 1, d ?? 1);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d) {
    return err({ kind: "invalid_date", message: `Calendar date "${m[1]}" does not exist` });
  }
  return ok(m[1]);
}

/** Returns whether `time` is an ISO clock time, alone or followed by an offset. */
function isIsoTime(time: string): boolean {
  const offsetAt = time.search(/[Z+-]/);
  if (offsetAt === -1) return ISO_CLOCK_RE.test(time);
  return ISO_CLOCK_RE.test(time.slice(0, offsetAt)) && ISO_OFFSET_RE.test(time.slice(offsetAt));
}

/** Accepts a `--since` value: a real calendar day, alone or followed by `T` and an ISO time. */
export function validateSince(value: string): Result<string, LedgerValidationError> {
  const [day, ...time] = value.split("T");
  const timeOk = time.length === 0 || (time.length === 1 && isIsoTime(time[0] ?? ""));
  if (!timeOk || !ledgerDatePartition(`${day}T`).ok) {
    return err({
      kind: "invalid_date",
      message: `Invalid --since "${value}": expected a date (YYYY-MM-DD) or an ISO time (YYYY-MM-DDTHH:MM:SSZ)`,
    });
  }
  return ok(value);
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function asIssue(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
}

function asMode(v: unknown): LedgerMode | null {
  return v === "M1" || v === "M2" || v === "M3" ? v : null;
}

/** Summarizes a run's entries for `RunIndex.listRuns`. */
export function summarizeRun(
  runId: string,
  scope: LedgerScope,
  entries: readonly LedgerEntry[],
): RunSummary {
  const first = entries[0];
  const started = entries.find((e) => e.type === "run_started");
  const outcome = [...entries].reverse().find((e) => e.type === "outcome");
  const startedAt = started?.at ?? first?.at ?? "";
  const dateRes = ledgerDatePartition(startedAt);
  return {
    runId,
    scope,
    date: dateRes.ok ? dateRes.value : "",
    startedAt,
    repo: asString(started?.data.repo),
    issue: asIssue(started?.data.issue),
    template: asString(started?.data.template),
    mode: asMode(started?.data.mode),
    outcomeStatus: asString(outcome?.data.status),
    entryCount: entries.length,
  };
}

/** Filters and orders run summaries according to a `RunIndexQuery`. */
export function filterRunSummaries(
  runs: readonly RunSummary[],
  query: RunIndexQuery = {},
): readonly RunSummary[] {
  let out = runs.filter((r) => {
    if (query.issue !== undefined && r.issue !== query.issue) return false;
    if (query.since !== undefined && r.startedAt < query.since) return false;
    return true;
  });
  out = [...out].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  return query.limit !== undefined && query.limit >= 0 ? out.slice(0, query.limit) : out;
}
