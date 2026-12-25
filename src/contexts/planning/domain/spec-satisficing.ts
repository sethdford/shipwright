/**
 * Pillar 1b (v12.0, ADR-0037): Specification Satisficing Detector & Adversarial Elicitation.
 *
 * Grounded in: arXiv:2611.16289 (Nov 2026) — "Eliciting and Mitigating Specification Satisficing
 * in Coding Agents".
 *
 * Adversarially hardened pure F1:
 *  - Single-pass lexer tracks string/template literals and comments (`//`, `/* *\/`, `#`) so:
 *    - Comment-spoofing (`// idempotency`, `label:// idempotency`, `return 1 # rollback`) fails.
 *    - String-literal spoofing (`const _ = "idempotency rollback fence"`) fails.
 *    - Fake string-embedded `/*` / `*\/` delimiters cannot hide hardcoded example checks.
 *  - Checks 7 implicit obligations plus string/numeric example overfitting across `===`, `==`,
 *    Yoda comparisons, `case <lit>:`, and `.includes(<lit>)`.
 */

import { mayHaveEffects } from "./change-effects";

export type ImplicitObligationKind =
  | "idempotency"
  | "partial_failure_rollback"
  | "concurrency_race"
  | "boundary_empty_overflow"
  | "unicode_encoding"
  | "error_contract"
  | "backwards_compat"
  | "example_overfitting";

export interface SatisficingFinding {
  readonly kind: ImplicitObligationKind;
  readonly severity: "block" | "warn";
  readonly message: string;
  readonly counterfactualChallenge: string;
}

export interface SatisficingChallengeReport {
  readonly schema: "satisficing-1";
  readonly verdict: "SOUND_CONTRACT" | "SATISFICING_RISK" | "SATISFICING_BLOCKED";
  readonly score: number;
  readonly obligationsChecked: readonly ImplicitObligationKind[];
  readonly findings: readonly SatisficingFinding[];
}

interface ObligationRule {
  readonly kind: ImplicitObligationKind;
  readonly triggerRe: RegExp;
  readonly satisfiedRe: RegExp;
  readonly severity: "block" | "warn";
  readonly message: string;
  readonly challenge: string;
}

const OBLIGATION_RULES: readonly ObligationRule[] = [
  {
    kind: "idempotency",
    triggerRe: /\b(create|retry|webhook|dispatch|enqueue|charge|write|mutate|post)\b/i,
    satisfiedRe: /\b(idempoten|dedup|alreadyExists|upsert|on\s+conflict|seenKey)/i,
    severity: "block",
    message: "Mutating/retryable operation lacks explicit idempotency or deduplication guard.",
    challenge:
      "Replay the exact same request twice concurrently: does the second call duplicate side effects?",
  },
  {
    kind: "partial_failure_rollback",
    triggerRe: /\b(multi[- ]?step|transaction|batch|migrate|persist|two[- ]?phase|commit)\b/i,
    satisfiedRe: /\b(rollback|compensat|transaction|atomic|finally|cleanup|revert)/i,
    severity: "block",
    message:
      "Multi-step state mutation omits rollback/compensation handling on mid-flight failure.",
    challenge: "Inject a failure after step 1 of 2: does state remain partially mutated?",
  },
  {
    kind: "concurrency_race",
    triggerRe: /\b(lease|lock|queue|worker|parallel|concurrent|claim|shared)\b/i,
    satisfiedRe: /\b(fence|epoch|mutex|compareAndSwap|cas\b|atomic|version|etag|lock)/i,
    severity: "block",
    message:
      "Concurrent resource manipulation lacks fencing, CAS, or optimistic concurrency guard.",
    challenge:
      "Run two claimers simultaneously with an expired lease: can the stale holder still write?",
  },
  {
    kind: "boundary_empty_overflow",
    triggerRe: /\b(parse|limit|budget|quota|count|pagination|index|slice|timeout|amount)\b/i,
    satisfiedRe:
      /(?:(?:\b(?:isFinite|NaN|length\s*===\s*0|Math\.max|Math\.min|clamp|Number\.isInteger)\b)|(?:<=|<|===)\s*0\b)/,
    severity: "warn",
    message:
      "Numeric/collection logic has no visible guard for 0, negative, NaN, empty, or overflow inputs.",
    challenge:
      "Pass 0, -1, NaN, Infinity, and empty array []: does the function fail closed cleanly?",
  },
  {
    kind: "unicode_encoding",
    triggerRe: /\b(unicode|utf-?8|i18n|slug|sanitize|filename|encoding|normaliz)/i,
    satisfiedRe: /\b(normalize\(|TextEncoder|TextDecoder|encodeURI|decodeURI|codePointAt|NFC|NFKC)/,
    severity: "warn",
    message:
      "Text/encoding requirement lacks visible Unicode normalization or UTF-8 boundary handling.",
    challenge:
      "Supply combining diacritics (e.g. e\\u0301 vs \\u00e9), emoji surrogate pairs, and null bytes: does behavior stay consistent?",
  },
  {
    kind: "error_contract",
    triggerRe: /\b(api|endpoint|cli|handler|parse|validate|auth|token)\b/i,
    satisfiedRe: /\b(err\(|throw new|exitCode|status:\s*4\d\d|return\s+false|invalid|denied)/i,
    severity: "warn",
    message: "Boundary handler does not expose a structured failure/error contract.",
    challenge:
      "Supply malformed UTF-8 or missing required fields: does it return a typed error without crashing?",
  },
  {
    kind: "backwards_compat",
    triggerRe: /\b(schema|rename|deprecate|v\d+|migration|protocol|format)\b/i,
    satisfiedRe: /\b(fallback|legacy|compat|alias|default|version|migrate)/i,
    severity: "warn",
    message:
      "Schema/protocol change lacks visible backwards-compatibility or version migration path.",
    challenge:
      "Load a persisted v(n-1) artifact after this change: does deserialization upgrade or fail cleanly?",
  },
];

/**
 * What a person has to look at before the change is merged. These findings compare words of the
 * request with words of the code, so they can be wrong: they ask a question, they prove nothing.
 * Nobody is asked what happens when a change that does nothing outside itself is done twice (ADR-0061).
 */
export const openObligations = (
  report: SatisficingChallengeReport,
  diffText: string,
): readonly SatisficingFinding[] =>
  report.findings.filter(
    (f) =>
      f.severity === "block" &&
      f.kind !== "example_overfitting" &&
      (f.kind !== "idempotency" || mayHaveEffects(diffText)),
  );

function extractAddedLines(diffText: string): string {
  const lines = diffText.split(/\r?\n/);
  const hasDiffMarkers = lines.some((l) => l.startsWith("+++") || l.startsWith("@@"));
  if (!hasDiffMarkers) return diffText;
  return lines
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1))
    .join("\n");
}

/** Where the comment that starts at `start` ends, or null when none starts there. */
function endOfComment(code: string, start: number): number | null {
  if (code[start] === "#" || code.startsWith("//", start)) {
    const end = code.indexOf("\n", start);
    return end < 0 ? code.length : end;
  }
  if (!code.startsWith("/*", start)) return null;
  const end = code.indexOf("*/", start + 2);
  return end < 0 ? code.length : end + 2;
}

function consumeQuoted(code: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < code.length) {
    if (code[i] === "\\") {
      i += 2;
      continue;
    }
    if (code[i] === quote) return i + 1;
    i += 1;
  }
  return code.length;
}

/**
 * Single-pass lexer stripping comments (`//`, `/* *\/`, `#`) while properly respecting string
 * and template literals. Also returns a string-contents-erased view so string-literal spoofing
 * (`const _ = "idempotency rollback fence"`) cannot satisfy executable obligation guards.
 */
function lexExecutableViews(code: string): {
  readonly noComments: string;
  readonly noCommentsOrStrings: string;
} {
  let noComments = "";
  let noStrings = "";
  let i = 0;
  while (i < code.length) {
    const ch = code[i] ?? "";
    const afterComment = endOfComment(code, i);
    if (afterComment !== null) {
      noComments += " ";
      noStrings += " ";
      i = afterComment;
      continue;
    }
    const isQuote = ch === "'" || ch === '"' || ch === "`";
    const end = isQuote ? consumeQuoted(code, i, ch) : i + 1;
    noComments += code.slice(i, end);
    noStrings += isQuote ? `${ch}${ch}` : ch;
    i = end;
  }
  return { noComments, noCommentsOrStrings: noStrings };
}

/** Strips block (`/* *\/`), line (`//`), and hash (`#`) comments while preserving string literals. */
export function stripCodeComments(code: string): string {
  return lexExecutableViews(code).noComments;
}

function matchesHardcodedLiteral(code: string, escaped: string, quoted: boolean): boolean {
  const token = quoted ? `["'\`]${escaped}["'\`]` : `\\b${escaped}\\b`;
  const patterns = [
    new RegExp(`={2,3}\\s*${token}`),
    new RegExp(`${token}\\s*={2,3}`),
    new RegExp(`\\bcase\\s+${token}\\s*:`),
    new RegExp(`\\.includes\\(\\s*${token}\\s*\\)`),
  ];
  return patterns.some((re) => re.test(code));
}

function countOverfitHits(specText: string, codeNoComments: string): number {
  const strLiterals = [...specText.matchAll(/["'`]([a-zA-Z0-9_:/.-]{6,40})["'`]/g)]
    .map((m) => m[1] ?? "")
    .filter((s) => !/^(https?:|application\/|utf-?8|string|number|boolean)$/i.test(s));
  let hits = 0;
  for (const lit of new Set(strLiterals)) {
    const escaped = lit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (matchesHardcodedLiteral(codeNoComments, escaped, true)) hits++;
  }
  const numLiterals = [...specText.matchAll(/\b(\d{4,9})\b/g)].map((m) => m[1] ?? "");
  for (const num of new Set(numLiterals)) {
    if (matchesHardcodedLiteral(codeNoComments, num, false)) hits++;
  }
  return hits;
}

function detectExampleOverfitting(
  specText: string,
  codeNoComments: string,
): SatisficingFinding | null {
  const hardcodedHits = countOverfitHits(specText, codeNoComments);
  if (hardcodedHits < 2) return null;
  return {
    kind: "example_overfitting",
    severity: "block",
    message: `Patch hardcodes ${hardcodedHits} literal example values from the specification in equality checks.`,
    counterfactualChallenge:
      "Replace every example value in the spec with fresh unseen inputs: does the implementation still hold?",
  };
}

function verdictFor(blockers: number, warns: number) {
  if (blockers > 0) return "SATISFICING_BLOCKED";
  if (warns > 0) return "SATISFICING_RISK";
  return "SOUND_CONTRACT";
}

/** Shipwright's own marks in the issues it files: "split:create:<id>" does not ask to create anything. */
const OWN_MARK = /<!-- shipwright-(?:idempotency-key|piece): [\w:=. -]{1,200} -->/g;

/**
 * Evaluates a specification and candidate diff for specification satisficing (arXiv:2611.16289).
 * Strips comments and string contents for obligation scanning so comment- and string-spoofing
 * cannot bypass detection, while inspecting string/numeric literals for example overfitting.
 */
export function detectSpecSatisficing(
  request: string,
  diffText: string,
): SatisficingChallengeReport {
  const specText = request.replaceAll(OWN_MARK, "");
  const { noComments, noCommentsOrStrings } = lexExecutableViews(extractAddedLines(diffText));
  const findings: SatisficingFinding[] = [];
  const checked: ImplicitObligationKind[] = [];

  for (const rule of OBLIGATION_RULES) {
    if (!rule.triggerRe.test(specText)) continue;
    checked.push(rule.kind);
    if (!rule.satisfiedRe.test(noCommentsOrStrings)) {
      findings.push({
        kind: rule.kind,
        severity: rule.severity,
        message: rule.message,
        counterfactualChallenge: rule.challenge,
      });
    }
  }

  checked.push("example_overfitting");
  const overfit = detectExampleOverfitting(specText, noComments);
  if (overfit) findings.push(overfit);

  const blockers = findings.filter((f) => f.severity === "block").length;
  const warns = findings.filter((f) => f.severity === "warn").length;
  const score = Math.max(0, 100 - blockers * 30 - warns * 10);
  const verdict = verdictFor(blockers, warns);

  return { schema: "satisficing-1", verdict, score, obligationsChecked: checked, findings };
}
