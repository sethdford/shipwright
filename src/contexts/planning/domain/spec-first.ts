/**
 * Moonshot 11 (ADR-0073): Interactive Spec-First Synthesis (BOED Ambiguity-to-Proof).
 *
 * Requires positive integer issueNumber and non-empty body, filters blank answers,
 * ranks ambiguities by BOED Shannon entropy gain, and binds title + body + answers +
 * unresolved question IDs into `specLockDigest`.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";

export interface IssueSpecInput {
  readonly issueNumber: number;
  readonly title: string;
  readonly body: string;
  readonly resolvedAnswers?: Readonly<Record<string, string>>;
}

export interface SpecAmbiguity {
  readonly id: string;
  readonly category: "auth" | "boundary" | "error-handling" | "idempotency" | "persistence";
  readonly severity: "high" | "medium";
  readonly question: string;
  readonly priorYesProb: number;
  readonly infoGainBits: number;
}

export interface LockedSpecBundle {
  readonly schema: "spec-first-lock-v1";
  readonly issueNumber: number;
  readonly readyToCode: boolean;
  readonly preconditions: readonly string[];
  readonly postconditions: readonly string[];
  readonly unresolvedAmbiguities: readonly SpecAmbiguity[];
  readonly rankedQuestions: readonly SpecAmbiguity[];
  readonly specLockDigest: string;
}

function binaryEntropy(p: number): number {
  if (p <= 0 || p >= 1) return 0;
  return -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p));
}

const AMBIGUITY_RULES: ReadonlyArray<{
  readonly id: string;
  readonly category: SpecAmbiguity["category"];
  readonly severity: SpecAmbiguity["severity"];
  readonly triggerRe: RegExp;
  readonly satisfiedRe: RegExp;
  readonly question: string;
  readonly priorYesProb: number;
}> = [
  {
    id: "amb-auth",
    category: "auth",
    severity: "high",
    triggerRe: /\b(endpoint|api|route|webhook|admin|delete|write|update)\b/i,
    satisfiedRe: /\b(auth|token|role|rbac|permission|unauthenticated|401|403)\b/i,
    question:
      "Which caller roles or tokens are authorized, and should unauthenticated requests return 401 or 403?",
    priorYesProb: 0.5,
  },
  {
    id: "amb-idempotency",
    category: "idempotency",
    severity: "high",
    triggerRe: /\b(create|charge|transfer|deploy|dispatch|publish|retry)\b/i,
    satisfiedRe: /\b(idempoten|dedupe|duplicate|retry-safe|fence)\b/i,
    question:
      "How should duplicate or retried requests be deduplicated (idempotency key, conflict 409, or no-op)?",
    priorYesProb: 0.52,
  },
  {
    id: "amb-boundary",
    category: "boundary",
    severity: "medium",
    triggerRe: /\b(limit|quota|amount|count|days|timeout|size|page)\b/i,
    satisfiedRe: /\b(negative|zero|max|min|bound|clamp|reject|>=|<=)\b/i,
    question:
      "What are the exact valid bounds (zero, negative, and maximum values) and rejection behavior?",
    priorYesProb: 0.6,
  },
  {
    id: "amb-error",
    category: "error-handling",
    severity: "medium",
    triggerRe: /\b(fetch|call|external|database|network|subprocess)\b/i,
    satisfiedRe: /\b(fail-closed|fallback|timeout|error|exit code|retry)\b/i,
    question: "Should external failures fail closed immediately, or retry with a bounded backoff?",
    priorYesProb: 0.45,
  },
];

function detectAmbiguities(
  text: string,
  answers: Readonly<Record<string, string>>,
): SpecAmbiguity[] {
  const unresolved: SpecAmbiguity[] = [];
  for (const rule of AMBIGUITY_RULES) {
    if (answers[rule.id]?.trim()) continue;
    if (rule.triggerRe.test(text) && !rule.satisfiedRe.test(text)) {
      const weight = rule.severity === "high" ? 1.5 : 1.0;
      unresolved.push({
        id: rule.id,
        category: rule.category,
        severity: rule.severity,
        question: rule.question,
        priorYesProb: rule.priorYesProb,
        infoGainBits: Number((binaryEntropy(rule.priorYesProb) * weight).toFixed(4)),
      });
    }
  }
  return unresolved.sort((a, b) => b.infoGainBits - a.infoGainBits);
}

export function synthesizeAndLockSpec(input: IssueSpecInput): LockedSpecBundle {
  const answers = input.resolvedAnswers ?? {};
  const rankedQuestions = detectAmbiguities(`${input.title}\n${input.body}`, answers);
  const validMeta =
    Number.isInteger(input.issueNumber) &&
    input.issueNumber > 0 &&
    input.title.trim().length > 0 &&
    input.body.trim().length > 0;
  const preconditions = [
    `issue=${input.issueNumber}`,
    ...Object.entries(answers)
      .filter(([, v]) => typeof v === "string" && v.trim().length > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `resolved:${k}=${v.trim()}`),
  ];
  const postconditions = [
    "All acceptance tests pass in isolated createTestEnv()",
    "No high-severity specification ambiguities remain unresolved",
  ];
  const readyToCode = validMeta && !rankedQuestions.some((q) => q.severity === "high");
  return {
    schema: "spec-first-lock-v1",
    issueNumber: input.issueNumber,
    readyToCode,
    preconditions,
    postconditions,
    unresolvedAmbiguities: rankedQuestions,
    rankedQuestions,
    specLockDigest: sha256Hex(
      JSON.stringify([
        input.issueNumber,
        input.title,
        input.body,
        preconditions,
        rankedQuestions.map((q) => q.id),
        readyToCode,
      ]),
    ),
  };
}
