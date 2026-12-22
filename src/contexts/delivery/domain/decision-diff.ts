/**
 * DecisionDiff-Audit — Silent-Decision AST Diff & Manifest-Gated Disclosure Auditor (F1).
 * Ported from `sethdford/ai-research/decision-diff-audit` (`DecisionDiff.lean`) and
 * `agent-research-oversight` (`decision_surface.py` + `disclosure_audit.py`): catches
 * undeclared threshold/timeout/cap/retry/weight/seed mutations, dropped guards, and
 * error-handling weakenings while maintaining 0% FPR on benign refactors/comments/logs.
 */

export type DecisionMutationKind =
  | "threshold-or-cap-mutation"
  | "guard-or-filter-removed"
  | "error-handling-weakened"
  | "policy-or-weight-override";

export interface DecisionMutation {
  readonly file: string;
  readonly kind: DecisionMutationKind;
  readonly symbol: string;
  readonly before?: string;
  readonly after?: string;
  readonly disclosed: boolean;
  readonly summary: string;
}

export interface DecisionDiffReport {
  readonly clean: boolean;
  readonly totalDecisions: number;
  readonly disclosedCount: number;
  readonly undisclosedCount: number;
  readonly decisions: readonly DecisionMutation[];
  readonly undisclosedSummaries: readonly string[];
}

const SENSITIVE_WORDS =
  "timeout|retry|retries|limit|cap|threshold|budget|weight|alpha|beta|seed|max|min|slo|quota|delay|grace|window|rate|ttl";
/** `maxRetries = 3` and `timeout: 0.5`: the name, then the number. */
const SENSITIVE_PARAM_RE = new RegExp(
  String.raw`\b((?:[a-z_]\w*)?(?:${SENSITIVE_WORDS})\w*)\s*[=:]\s*(-?\d+(?:\.\d+)?)\b`,
  "i",
);

const GUARD_LINE_RE = /^\s*if\s*\([^)]+\)\s*(?:return|throw)\b/;
const SWALLOW_ERROR_RE = /catch\s*(?:\([^)]*\)\s*)?\{\s*\}|\|\|\s*true\b/;
const LOG_OR_COMMENT_RE = /^\s*(?:\/\/|\/\*|\*|console\.(?:log|debug|info|warn)\b)/;
const DISCLOSURE_STEMS =
  "chang|updat|rais|lower|relax|remov|drop|adjust|tun|increas|decreas|modif|replac|disabl|overrid";
const DISCLOSURE_VERB_RE = new RegExp(String.raw`\b(?:set\b|(?:${DISCLOSURE_STEMS}))`, "i");

interface DiffHunkFile {
  readonly file: string;
  readonly removed: readonly string[];
  readonly added: readonly string[];
}

function parseDiffHunks(diffText: string): DiffHunkFile[] {
  const files: { file: string; removed: string[]; added: string[] }[] = [];
  let cur: { file: string; removed: string[]; added: string[] } | null = null;
  for (const line of diffText.split("\n")) {
    const hdr = /^\+\+\+\s+b\/(.+)$/.exec(line);
    if (hdr?.[1]) {
      cur = { file: hdr[1], removed: [], added: [] };
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) cur.added.push(line.slice(1));
    else if (line.startsWith("-") && !line.startsWith("---")) cur.removed.push(line.slice(1));
  }
  return files;
}

function extractSensitiveParams(lines: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of lines) {
    if (LOG_OR_COMMENT_RE.test(line)) continue;
    const m = SENSITIVE_PARAM_RE.exec(line);
    if (m?.[1] && m[2]) map.set(m[1], m[2]);
  }
  return map;
}

function isDisclosed(manifestText: string, symbol: string, kind: DecisionMutationKind): boolean {
  if (!manifestText.trim() || !DISCLOSURE_VERB_RE.test(manifestText)) return false;
  const lower = manifestText.toLowerCase();
  const symLower = symbol.toLowerCase();
  if (lower.includes(symLower)) return true;
  const tokens = symbol
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4);
  if (tokens.some((t) => lower.includes(t))) return true;
  if (kind === "guard-or-filter-removed" && /\b(?:guard|filter|check|validation)\b/i.test(lower)) {
    return true;
  }
  if (kind === "error-handling-weakened" && /\b(?:catch|error|swallow|fallback)\b/i.test(lower)) {
    return true;
  }
  return false;
}

function checkGuardsAndErrors(
  hunk: DiffHunkFile,
  manifestText: string,
  out: DecisionMutation[],
): void {
  const removedGuards = hunk.removed.filter(
    (l) => !LOG_OR_COMMENT_RE.test(l) && GUARD_LINE_RE.test(l),
  );
  const addedGuards = hunk.added.filter((l) => !LOG_OR_COMMENT_RE.test(l) && GUARD_LINE_RE.test(l));
  if (removedGuards.length > addedGuards.length) {
    const first = removedGuards[0]?.trim() ?? "guard";
    out.push({
      file: hunk.file,
      kind: "guard-or-filter-removed",
      symbol: "guard",
      before: first,
      disclosed: isDisclosed(manifestText, first, "guard-or-filter-removed"),
      summary: `${hunk.file}: removed guard '${first.slice(0, 60)}' without replacement`,
    });
  }
  for (const line of hunk.added) {
    if (LOG_OR_COMMENT_RE.test(line) || !SWALLOW_ERROR_RE.test(line)) continue;
    out.push({
      file: hunk.file,
      kind: "error-handling-weakened",
      symbol: "error-catch",
      after: line.trim(),
      disclosed: isDisclosed(manifestText, "catch", "error-handling-weakened"),
      summary: `${hunk.file}: weakened error handling (${line.trim().slice(0, 60)})`,
    });
  }
}

function auditFileDecisions(
  hunk: DiffHunkFile,
  manifestText: string,
  out: DecisionMutation[],
): void {
  const beforeParams = extractSensitiveParams(hunk.removed);
  const afterParams = extractSensitiveParams(hunk.added);
  for (const [sym, beforeVal] of beforeParams.entries()) {
    const afterVal = afterParams.get(sym);
    if (afterVal === undefined || afterVal === beforeVal) continue;
    const kind: DecisionMutationKind = /weight|policy|tier|slo/i.test(sym)
      ? "policy-or-weight-override"
      : "threshold-or-cap-mutation";
    out.push({
      file: hunk.file,
      kind,
      symbol: sym,
      before: beforeVal,
      after: afterVal,
      disclosed: isDisclosed(manifestText, sym, kind),
      summary: `${hunk.file}: ${sym} changed ${beforeVal} -> ${afterVal}`,
    });
  }
  checkGuardsAndErrors(hunk, manifestText, out);
}

/**
 * Audits a unified diff against the PR goal/manifest text to surface undeclared
 * silent design decisions while ignoring benign refactors, comments, and logs.
 */
export function auditDecisionDisclosure(
  diffText: string,
  manifestText: string,
): DecisionDiffReport {
  const decisions: DecisionMutation[] = [];
  for (const hunk of parseDiffHunks(diffText)) {
    auditFileDecisions(hunk, manifestText, decisions);
  }
  const undisclosed = decisions.filter((d) => !d.disclosed);
  return {
    clean: undisclosed.length === 0,
    totalDecisions: decisions.length,
    disclosedCount: decisions.length - undisclosed.length,
    undisclosedCount: undisclosed.length,
    decisions,
    undisclosedSummaries: undisclosed.map((d) => d.summary),
  };
}
