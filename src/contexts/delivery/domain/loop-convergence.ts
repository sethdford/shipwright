import { trimEndChars } from "../../../shared/kernel/text";

export type LoopStatus =
  | "running"
  | "complete"
  | "max_iterations"
  | "circuit_breaker"
  | "budget_exhausted"
  | "already_done"
  | "paused"
  | "cancelled"
  | "failed";

export interface LoopRunState {
  readonly runId: string;
  readonly goal: string;
  readonly iteration: number;
  readonly maxIterations: number;
  readonly extensionCount: number;
  readonly maxExtensions: number;
  readonly extensionSize: number;
  readonly autoExtend: boolean;
  readonly consecutiveFailures: number;
  readonly circuitBreakerThreshold: number;
  readonly minProgressLines: number;
  readonly totalCommits: number;
  readonly velocityHistory: readonly number[];
  readonly stucknessCount: number;
  readonly status: LoopStatus;
  readonly loopStartCommit: string;
  readonly testPassed: boolean;
  readonly qualityGatePassed: boolean;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
}

export interface ExtractedClaudeOutput {
  readonly text: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly sessionId?: string;
  readonly denied?: readonly string[];
  /** The result message itself, which also says whether the call was stopped or failed. */
  readonly record?: object;
}

interface RawClaudeRecord {
  readonly type?: unknown;
  readonly result?: unknown;
  readonly content?: unknown;
  readonly total_cost_usd?: unknown;
  readonly session_id?: unknown;
  readonly permission_denials?: unknown;
  readonly usage?: {
    readonly input_tokens?: unknown;
    readonly output_tokens?: unknown;
    readonly cache_read_input_tokens?: unknown;
    readonly cache_creation_input_tokens?: unknown;
  };
}

const toNum = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;

/** One line per refused tool call: the tool and the start of its command or path. */
function deniedCalls(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((d: { tool_name?: unknown; tool_input?: Record<string, unknown> } | null) => {
    const what = d?.tool_input?.command ?? d?.tool_input?.file_path ?? "";
    return `${d?.tool_name ?? "tool"}: ${what}`.replace(/\s+/g, " ").slice(0, 120);
  });
}

function textFor(rec: RawClaudeRecord) {
  if (typeof rec.result === "string") return rec.result;
  if (typeof rec.content === "string") return rec.content;
  return "";
}

function extractRecord(rec: RawClaudeRecord): ExtractedClaudeOutput {
  const text = textFor(rec);
  const u = rec.usage;
  const inputTokens =
    toNum(u?.input_tokens) +
    toNum(u?.cache_read_input_tokens) +
    toNum(u?.cache_creation_input_tokens);
  const outputTokens = toNum(u?.output_tokens);
  const costUsd = toNum(rec.total_cost_usd);
  const sessionId = typeof rec.session_id === "string" ? rec.session_id : undefined;
  const denied = deniedCalls(rec.permission_denials);
  const more = denied.length > 0 ? { denied, record: rec } : { record: rec };
  return { text: text || "(no output)", inputTokens, outputTokens, costUsd, sessionId, ...more };
}

function tryJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Parses Claude JSON array, JSON object, NDJSON, or plain text output safely. */
export function extractClaudeOutput(raw: string): ExtractedClaudeOutput {
  const trimmed = raw.trim();
  if (!trimmed) return { text: "(no output)", inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const parsed = tryJson(trimmed);
  if (Array.isArray(parsed)) {
    const records = parsed.filter((x): x is RawClaudeRecord => typeof x === "object" && x !== null);
    const chosen =
      [...records].reverse().find((r) => r.type === "result") ?? records[records.length - 1];
    if (chosen) return extractRecord(chosen);
  } else if (typeof parsed === "object" && parsed !== null) {
    return extractRecord(parsed as RawClaudeRecord);
  }
  for (const line of trimmed.split("\n").reverse()) {
    const item = tryJson(line.trim());
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const rec = item as RawClaudeRecord;
      if (rec.type === "result" || typeof rec.result === "string") return extractRecord(rec);
    }
  }
  return { text: trimmed, inputTokens: 0, outputTokens: 0, costUsd: 0 };
}

export const hasCompletionSignal = (text: string): boolean => text.includes("LOOP_COMPLETE");

/** Text for a later prompt: it must not carry a marker that ends a loop. */
export const withoutLoopMarkers = (text: string): string =>
  text.replace(/\b(?:LOOP_COMPLETE|ALREADY_DONE:?|LOCKED_TEST_WRONG:?)/g, "").trim();

/** The evidence after an `ALREADY_DONE:` line start (goal met before any change), or null. */
export function alreadyDoneEvidence(text: string): string | null {
  const m = /^[ \t>*`]{0,4}ALREADY_DONE:[ \t]{0,4}([^\n]{1,300})/m.exec(text);
  const evidence = trimEndChars(m?.[1] ?? "", "`").trim();
  return evidence ? evidence : null;
}

export function computeVelocityAvg(history: readonly number[]): number {
  if (history.length === 0) return 0;
  return Math.floor(history.reduce((a, b) => a + b, 0) / history.length);
}

export interface MaxIterationDecision {
  readonly stop: boolean;
  readonly extendedBy: number;
  readonly nextMaxIterations: number;
  readonly nextExtensionCount: number;
  readonly reason?: string;
}

function deltaFor(avg: number, state: LoopRunState) {
  if (avg > 20) return state.extensionSize + 3;
  if (avg < 5) return Math.max(1, state.extensionSize - 2);
  return state.extensionSize;
}

function tryAutoExtend(state: LoopRunState, lastOutput: string): MaxIterationDecision {
  const canExtend =
    (state.consecutiveFailures < 2 && !hasCompletionSignal(lastOutput)) ||
    !state.testPassed ||
    !state.qualityGatePassed;
  if (!canExtend) {
    return {
      stop: true,
      extendedBy: 0,
      nextMaxIterations: state.maxIterations,
      nextExtensionCount: state.extensionCount,
      reason: "Max iterations reached — no recent progress detected",
    };
  }
  const avg = computeVelocityAvg(state.velocityHistory);
  const delta = deltaFor(avg, state);
  return {
    stop: false,
    extendedBy: delta,
    nextMaxIterations: state.maxIterations + delta,
    nextExtensionCount: state.extensionCount + 1,
    reason: !state.testPassed ? "tests not yet passing" : "work in progress with recent progress",
  };
}

export function evaluateMaxIterations(
  state: LoopRunState,
  lastOutput: string,
): MaxIterationDecision {
  if (state.iteration < state.maxIterations) {
    return {
      stop: false,
      extendedBy: 0,
      nextMaxIterations: state.maxIterations,
      nextExtensionCount: state.extensionCount,
    };
  }
  if (!state.autoExtend || state.extensionCount >= state.maxExtensions) {
    const reason =
      state.extensionCount >= state.maxExtensions
        ? `Hard cap reached (${state.extensionCount}/${state.maxExtensions} extensions)`
        : `Max iterations (${state.maxIterations}) reached`;
    return {
      stop: true,
      extendedBy: 0,
      nextMaxIterations: state.maxIterations,
      nextExtensionCount: state.extensionCount,
      reason,
    };
  }
  return tryAutoExtend(state, lastOutput);
}

export interface StucknessSample {
  readonly diffHash: string;
  readonly errorHash: string;
  readonly exitCode: number;
}

export interface StucknessInput {
  readonly iteration: number;
  readonly maxIterations: number;
  readonly testPassed: boolean;
  readonly qualityGatePassed: boolean;
  readonly diffLines: number;
  readonly recentLogs: readonly string[];
  readonly samples: readonly StucknessSample[];
}

export interface StucknessResult {
  readonly stuck: boolean;
  readonly signals: number;
  readonly reasons: readonly string[];
  readonly hint: string;
}

function lineOverlapPct(a: string, b: string): number {
  const linesA = a
    .split("\n")
    .slice(-50)
    .map((l) => l.trim())
    .filter(Boolean);
  if (linesA.length === 0) return 0;
  const setB = new Set(
    b
      .split("\n")
      .slice(-50)
      .map((l) => l.trim())
      .filter(Boolean),
  );
  let common = 0;
  for (const line of linesA) if (setB.has(line)) common++;
  return Math.floor((common * 100) / linesA.length);
}

function collectSampleReasons(samples: readonly StucknessSample[]): string[] {
  const last3 = samples.slice(-3);
  if (last3.length < 3) return [];
  const reasons: string[] = [];
  if (new Set(last3.map((s) => s.diffHash)).size <= 1) {
    reasons.push("identical or zero git diffs in last 3 iterations");
  }
  const errs = last3.map((s) => s.errorHash).filter((h) => h && h !== "none");
  if (errs.length === 3 && new Set(errs).size === 1) {
    reasons.push("same error in last 3 iterations");
  }
  const exits = last3.map((s) => s.exitCode);
  if (exits[0] !== 0 && new Set(exits).size === 1) {
    reasons.push(`same non-zero exit code (${exits[0]}) in last 3 iterations`);
  }
  return reasons;
}

/** Evaluates multi-signal stuckness across recent iterations. */
export function detectStuckness(input: StucknessInput): StucknessResult {
  const reasons = collectSampleReasons(input.samples);
  if (input.iteration >= 3 && input.recentLogs.length >= 2) {
    const a = input.recentLogs[input.recentLogs.length - 1] ?? "";
    const b = input.recentLogs[input.recentLogs.length - 2] ?? "";
    const pct = lineOverlapPct(a, b);
    if (pct >= 90) reasons.push(`high text overlap (${pct}%) between iterations`);
  }
  if (input.diffLines < 5 && input.iteration > 2) {
    reasons.push("no code changes in last iteration");
  }
  const pctUsed =
    input.maxIterations > 0 ? Math.floor((input.iteration * 100) / input.maxIterations) : 0;
  if (pctUsed > 70 && !input.testPassed) {
    reasons.push(`used ${pctUsed}% of iteration budget without passing tests`);
  }
  let signals = reasons.length;
  if (input.testPassed && input.qualityGatePassed && signals >= 2) signals--;
  const stuck = signals >= 2;
  const hint = stuck
    ? `IMPORTANT: The loop appears stuck. Try a fundamentally different strategy. Reasons: ${reasons.join("; ")}`
    : "";
  return { stuck, signals, reasons, hint };
}
