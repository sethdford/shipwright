/**
 * Pure F1 Trajectory-Informed Context Folding (arXiv:2610.37120; SWE-Pruner arXiv:2601.16746).
 *
 * Compacts multi-iteration build loop traces into a bounded O(1) structured working memory:
 * what changed, what failed, ruled-out repeating error signatures, and active constraints from
 * the execution critic or guardrails — preventing context rot across long loops.
 */

export interface FoldedAttempt {
  readonly iteration: number;
  readonly insertions: number;
  readonly testsPassed: boolean;
  readonly errorSignature: string;
  readonly summary: string;
}

export interface FoldedWorkingMemory {
  readonly attempts: readonly FoldedAttempt[];
  readonly ruledOut: readonly string[];
  readonly activeConstraints: readonly string[];
  readonly maxInsertionsSeen: number;
}

export interface FoldIterationInput {
  readonly iteration: number;
  readonly insertions: number;
  readonly testsPassed: boolean;
  readonly testOutput: string;
  readonly agentSummary: string;
  readonly secretLeaks?: readonly string[];
}

const MAX_ATTEMPTS = 6;
const MAX_RULED_OUT = 6;
const MAX_CONSTRAINTS = 6;
const MAX_SIG_LEN = 160;
const MAX_SUMMARY_LEN = 140;
const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const ERROR_LINE_RE =
  /\b(error|fail|failed|assertion|expected|exception|typeerror|referenceerror|syntaxerror|ts\d{4}|cannot find)\b|✗/i;

export function emptyFoldedMemory(): FoldedWorkingMemory {
  return { attempts: [], ruledOut: [], activeConstraints: [], maxInsertionsSeen: 0 };
}

function cleanLine(raw: string, maxLen: number): string {
  return raw.replace(ANSI_RE, "").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

/** Extracts a concise, normalized error signature from verbose test or build output. */
export function extractErrorSignature(raw: string): string {
  if (!raw.trim()) return "";
  const lines = raw
    .split("\n")
    .map((l) => cleanLine(l, MAX_SIG_LEN))
    .filter((l) => l.length > 0);
  const hit = lines.find((l) => ERROR_LINE_RE.test(l));
  return hit ?? lines[0] ?? "";
}

function appendUniqueCapped(
  prev: readonly string[],
  additions: readonly string[],
  cap: number,
): readonly string[] {
  const out = [...prev];
  for (const item of additions) {
    const norm = cleanLine(item, MAX_SIG_LEN);
    if (!norm || out.includes(norm)) continue;
    out.push(norm);
  }
  return out.slice(-cap);
}

/** Folds one completed iteration into the bounded `FoldedWorkingMemory`. */
export function foldIterationMemory(
  prev: FoldedWorkingMemory,
  input: FoldIterationInput,
): FoldedWorkingMemory {
  const errorSignature = input.testsPassed ? "" : extractErrorSignature(input.testOutput);
  const attempt: FoldedAttempt = {
    iteration: input.iteration,
    insertions: input.insertions,
    testsPassed: input.testsPassed,
    errorSignature,
    summary: cleanLine(input.agentSummary, MAX_SUMMARY_LEN),
  };
  const attempts = [...prev.attempts, attempt].slice(-MAX_ATTEMPTS);
  const newRuledOut: string[] = [];
  if (errorSignature && prev.attempts.some((a) => a.errorSignature === errorSignature)) {
    newRuledOut.push(`Repeating failure (do not retry same approach): ${errorSignature}`);
  }
  if (input.insertions === 0 && prev.attempts.some((a) => a.insertions === 0)) {
    newRuledOut.push("Zero-diff exploration without edits — apply concrete code changes first.");
  }
  const newConstraints = (input.secretLeaks ?? []).map((s) => `Guardrail block: ${s}`);
  return {
    attempts,
    ruledOut: appendUniqueCapped(prev.ruledOut, newRuledOut, MAX_RULED_OUT),
    activeConstraints: appendUniqueCapped(prev.activeConstraints, newConstraints, MAX_CONSTRAINTS),
    maxInsertionsSeen: Math.max(prev.maxInsertionsSeen, input.insertions),
  };
}

/** Records probe-critic rejection findings as active constraints in working memory. */
export function recordCriticConstraints(
  prev: FoldedWorkingMemory,
  findings: readonly string[],
): FoldedWorkingMemory {
  return {
    ...prev,
    activeConstraints: appendUniqueCapped(prev.activeConstraints, findings, MAX_CONSTRAINTS),
  };
}

/** Renders bounded trajectory-folded working memory for iteration >= 2 (empty on iteration 1). */
export function renderFoldedMemory(mem: FoldedWorkingMemory): string {
  if (mem.attempts.length === 0) return "";
  const lines: string[] = ["Recent iterations (compressed):"];
  for (const a of mem.attempts) {
    const status = a.testsPassed ? "PASS" : "FAIL";
    const errPart = a.errorSignature ? ` — ${a.errorSignature}` : "";
    lines.push(`- Iter ${a.iteration}: +${a.insertions} lines, tests=${status}${errPart}`);
  }
  if (mem.ruledOut.length > 0) {
    lines.push("", "Ruled-out / repeating traps:");
    for (const r of mem.ruledOut) lines.push(`- ${r}`);
  }
  if (mem.activeConstraints.length > 0) {
    lines.push("", "Active constraints to satisfy:");
    for (const c of mem.activeConstraints) lines.push(`- ${c}`);
  }
  return lines.join("\n");
}
