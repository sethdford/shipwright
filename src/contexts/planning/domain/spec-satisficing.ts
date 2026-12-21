/**
 * Pillar 1b (v12.0, ADR-0037): Specification Satisficing Detector & Adversarial Elicitation.
 *
 * Grounded in: arXiv:2611.16289 (Nov 2026) — "Eliciting and Mitigating Specification Satisficing
 * in Coding Agents".
 *
 * Detects when a candidate patch merely satisfices (passes literal examples or happy-path tests)
 * while omitting implicit engineering obligations (idempotency, partial-failure rollback,
 * concurrency/race safety, boundary/empty/overflow checks, backwards compatibility, error codes)
 * or hardcoding example values. Pure F1 (zero I/O).
 */

export type ImplicitObligationKind =
  | "idempotency"
  | "partial_failure_rollback"
  | "concurrency_race"
  | "boundary_empty_overflow"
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
      /\b(isFinite|NaN|<= 0|< 0|=== 0|length === 0|Math\.max|Math\.min|clamp|Number\.isInteger)\b/,
    severity: "warn",
    message:
      "Numeric/collection logic has no visible guard for 0, negative, NaN, empty, or overflow inputs.",
    challenge:
      "Pass 0, -1, NaN, Infinity, and empty array []: does the function fail closed cleanly?",
  },
  {
    kind: "error_contract",
    triggerRe: /\b(api|endpoint|cli|handler|parse|validate|auth|token)\b/i,
    satisfiedRe: /\b(err\(|throw new|exitCode|status:\s*4\d\d|return\s+false|invalid|denied)\b/i,
    severity: "warn",
    message: "Boundary handler does not expose a structured failure/error contract.",
    challenge:
      "Supply malformed UTF-8 or missing required fields: does it return a typed error without crashing?",
  },
  {
    kind: "backwards_compat",
    triggerRe: /\b(schema|rename|deprecate|v\d+|migration|protocol|format)\b/i,
    satisfiedRe: /\b(fallback|legacy|compat|alias|default|version|migrate)\b/i,
    severity: "warn",
    message:
      "Schema/protocol change lacks visible backwards-compatibility or version migration path.",
    challenge:
      "Load a persisted v(n-1) artifact after this change: does deserialization upgrade or fail cleanly?",
  },
];

function extractAddedLines(diffText: string): string {
  return diffText
    .split(/\r?\n/)
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1))
    .join("\n");
}

function detectExampleOverfitting(specText: string, addedCode: string): SatisficingFinding | null {
  const literals = [...specText.matchAll(/["'`]([a-zA-Z0-9_:/.-]{6,40})["'`]/g)]
    .map((m) => m[1] ?? "")
    .filter((s) => !/^(https?:|application\/|utf-?8|string|number|boolean)$/i.test(s));
  const uniqueLiterals = [...new Set(literals)];
  let hardcodedHits = 0;
  for (const lit of uniqueLiterals) {
    const escaped = lit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`===\\s*["'\`]${escaped}["'\`]`).test(addedCode)) {
      hardcodedHits++;
    }
  }
  if (hardcodedHits >= 2) {
    return {
      kind: "example_overfitting",
      severity: "block",
      message: `Patch hardcodes ${hardcodedHits} literal example strings from the specification in equality checks.`,
      counterfactualChallenge:
        "Replace every example value in the spec with fresh unseen inputs: does the implementation still hold?",
    };
  }
  return null;
}

/**
 * Evaluates a specification and candidate diff for specification satisficing (arXiv:2611.16289).
 * Returns `SATISFICING_BLOCKED` on blocking implicit-obligation gaps or example overfitting.
 */
export function detectSpecSatisficing(
  specText: string,
  diffText: string,
): SatisficingChallengeReport {
  const added = extractAddedLines(diffText) || diffText;
  const findings: SatisficingFinding[] = [];
  const checked: ImplicitObligationKind[] = [];

  for (const rule of OBLIGATION_RULES) {
    if (!rule.triggerRe.test(specText)) continue;
    checked.push(rule.kind);
    if (!rule.satisfiedRe.test(added)) {
      findings.push({
        kind: rule.kind,
        severity: rule.severity,
        message: rule.message,
        counterfactualChallenge: rule.challenge,
      });
    }
  }

  checked.push("example_overfitting");
  const overfit = detectExampleOverfitting(specText, added);
  if (overfit) findings.push(overfit);

  const blockers = findings.filter((f) => f.severity === "block").length;
  const warns = findings.filter((f) => f.severity === "warn").length;
  const score = Math.max(0, 100 - blockers * 30 - warns * 10);
  const verdict =
    blockers > 0 ? "SATISFICING_BLOCKED" : warns > 0 ? "SATISFICING_RISK" : "SOUND_CONTRACT";

  return {
    schema: "satisficing-1",
    verdict,
    score,
    obligationsChecked: checked,
    findings,
  };
}
