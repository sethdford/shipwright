import { byCodeUnit } from "../../../shared/kernel/order";

/**
 * Pure F1 Cross-Attempt Shared Blackboard for Parallel & Adaptive Agent Teams
 * (arXiv:2611.09798, Nov 6, 2026 + Persistent Cross-Attempt State Optimization, arXiv:2604.03632).
 *
 * Publishes ONLY execution-verified discoveries from completed attempts (failing test dead-ends,
 * localized file paths, passing signals, Z3 counterexample witnesses) into a bounded shared
 * blackboard so subsequent attempts compound knowledge instead of repeating dead-end traps.
 */

export type BlackboardFactKind =
  "dead_end" | "localized_file" | "verified_witness" | "passing_signal";

export interface BlackboardFact {
  readonly id: string;
  readonly attemptId: string;
  readonly kind: BlackboardFactKind;
  readonly summary: string;
  readonly files: readonly string[];
}

export interface SharedBlackboard {
  readonly facts: readonly BlackboardFact[];
  readonly attemptsContributed: readonly string[];
}

export interface AttemptOutcomeSignal {
  readonly attemptId: string;
  readonly passed: boolean;
  readonly touchedFiles: readonly string[];
  readonly failureTail?: string;
  readonly witnessNote?: string;
}

const MAX_BLACKBOARD_FACTS = 16;
const MAX_SUMMARY_CHARS = 160;
const DIFF_HEADER_RE = /^diff --git a\/.+? b\/(.+)$/;

export function emptyBlackboard(): SharedBlackboard {
  return { facts: [], attemptsContributed: [] };
}

/** Extracts unique modified file paths from a unified git diff. */
export function extractPatchFilePaths(patch: string): readonly string[] {
  const seen = new Set<string>();
  for (const line of patch.split("\n")) {
    const m = DIFF_HEADER_RE.exec(line);
    if (m?.[1]) seen.add(m[1].trim());
  }
  return [...seen].sort(byCodeUnit).slice(0, 12);
}

function cleanLine(raw: string): string {
  const flat = raw.replace(/\s+/g, " ").trim();
  return flat.length <= MAX_SUMMARY_CHARS ? flat : `${flat.slice(0, MAX_SUMMARY_CHARS - 1)}…`;
}

function addFact(
  facts: BlackboardFact[],
  attemptId: string,
  kind: BlackboardFactKind,
  summary: string,
  files: readonly string[],
): void {
  const cleaned = cleanLine(summary);
  if (!cleaned) return;
  if (facts.some((f) => f.kind === kind && f.summary === cleaned)) return;
  facts.push({ id: `bb-${facts.length + 1}`, attemptId, kind, summary: cleaned, files });
}

/** Publishes execution-verified facts from a finished attempt onto the shared blackboard. */
export function publishAttemptOutcome(
  board: SharedBlackboard,
  signal: AttemptOutcomeSignal,
): SharedBlackboard {
  const facts = [...board.facts];
  const files = signal.touchedFiles.slice(0, 8);
  if (!signal.passed && signal.failureTail) {
    addFact(facts, signal.attemptId, "dead_end", signal.failureTail, files);
  }
  if (signal.passed && files.length > 0) {
    addFact(
      facts,
      signal.attemptId,
      "passing_signal",
      `Attempt ${signal.attemptId} passed tests editing ${files.join(", ")}`,
      files,
    );
  }
  if (files.length > 0) {
    addFact(
      facts,
      signal.attemptId,
      "localized_file",
      `Relevant files touched: ${files.join(", ")}`,
      files,
    );
  }
  if (signal.witnessNote) {
    addFact(facts, signal.attemptId, "verified_witness", signal.witnessNote, files);
  }
  const contributors = board.attemptsContributed.includes(signal.attemptId)
    ? board.attemptsContributed
    : [...board.attemptsContributed, signal.attemptId];
  return { facts: facts.slice(-MAX_BLACKBOARD_FACTS), attemptsContributed: contributors };
}

/** Renders a bounded prompt section of cross-attempt verified discoveries for subsequent builders. */
export function renderBlackboardBrief(board: SharedBlackboard): string {
  if (board.facts.length === 0) return "";
  const lines = [
    `## Cross-Attempt Shared Blackboard (${board.attemptsContributed.length} prior attempt(s))`,
    "Use these execution-verified findings from earlier attempts; do NOT repeat failed dead-ends:",
  ];
  for (const f of board.facts) {
    const scope = f.files.length > 0 ? ` [${f.files.join(", ")}]` : "";
    lines.push(`- [${f.kind} · ${f.attemptId}]${scope} ${f.summary}`);
  }
  return lines.join("\n");
}
