/**
 * Shipwright v8.0 Pillar 4 (`SGVR` + Active Ambiguity Entropy Gate, arXiv:2612.26814):
 * Sub-Goal Verifiable Milestone Compiler & Pre-Execution Ambiguity Entropy Gate (F1 pure domain).
 *
 * Cuts wasted tokens on under-specified issues by measuring normalized ambiguity entropy (0..1)
 * and generating 1–3 highest-information-gain clarification questions BEFORE coding starts,
 * then binding `plan.md` steps into executable sub-goal milestones to catch mid-run drift early.
 */

export type AmbiguityDimension =
  | "acceptance_criteria"
  | "vague_terms"
  | "error_edge_behavior"
  | "auth_ownership"
  | "unresolved_dependencies";

export interface ClarificationQuestion {
  readonly dimension: AmbiguityDimension;
  readonly informationGain: number; // 0..1
  readonly question: string;
}

export interface AmbiguityReport {
  readonly schema: 1;
  readonly entropyScore: number; // 0..1
  readonly maxEntropy: number;
  readonly verdict: "PROCEED" | "ASK_CLARIFICATION";
  readonly findings: readonly string[];
  readonly questions: readonly ClarificationQuestion[];
}

export type MilestoneCheckKind = "test" | "typecheck" | "spec" | "file_exists" | "diff_bound";

export interface PlanMilestone {
  readonly id: string;
  readonly index: number;
  readonly title: string;
  readonly checkKind: MilestoneCheckKind;
  readonly checkHint: string;
  readonly required: boolean;
}

export interface MilestoneOutcome {
  readonly id: string;
  readonly passed: boolean;
  readonly detail?: string;
}

export interface SgvrEvaluation {
  readonly schema: 1;
  readonly totalMilestones: number;
  readonly passedMilestones: number;
  readonly skeletonVerificationRate: number; // 0..1
  readonly verdict: "ON_TRACK" | "DRIFT_DETECTED";
  readonly failedMilestoneIds: readonly string[];
}

const VAGUE_TERM_PATTERNS: readonly RegExp[] = [
  /\b(?:fast|quick|performant)\b/i,
  /\b(?:clean|nice|intuitive|modern|better|good\s+ux)\b/i,
  /\b(?:handle\s+errors?\s+properly|as\s+appropriate|properly|etc\.?)\b/i,
];

const UNRESOLVED_RE = /\b(?:tbd|todo|figure\s+out|decide\s+later|\?\?\?)\b/i;
const CRITERIA_RE =
  /(?:REQ-\d+|-\s*\[[ xX]\]|\b(?:must|shall)\b.*(?:\d+|return|exit|throw|reject))/i;
const ERROR_EDGE_RE =
  /\b(?:error|fail|invalid|timeout|empty|boundary|reject|exit\s+\d+|4\d\d|5\d\d)\b/i;
const AUTH_SURFACE_RE = /\b(?:api|endpoint|route|user|account|admin|database|secret|delete)\b/i;
const AUTH_POLICY_RE = /\b(?:auth|permission|rbac|role|owner|token|unauthenticated|401|403)\b/i;

interface AmbiguityRule {
  readonly dimension: AmbiguityDimension;
  readonly weight: number;
  readonly informationGain: number;
  readonly test: (text: string) => boolean;
  readonly finding: string;
  readonly question: string;
}

const AMBIGUITY_RULES: readonly AmbiguityRule[] = [
  {
    dimension: "acceptance_criteria",
    weight: 0.3,
    informationGain: 0.95,
    test: (t) => !CRITERIA_RE.test(t),
    finding: "Missing measurable acceptance criteria (no REQ-NNN, checklist, or testable bounds)",
    question:
      "What concrete pass/fail acceptance criteria (inputs, expected outputs, exit codes) define done?",
  },
  {
    dimension: "error_edge_behavior",
    weight: 0.2,
    informationGain: 0.78,
    test: (t) => !ERROR_EDGE_RE.test(t),
    finding: "Missing error, boundary, and failure-mode behavior",
    question:
      "How should invalid inputs, empty states, or downstream failures behave (fail-closed code/message)?",
  },
  {
    dimension: "auth_ownership",
    weight: 0.15,
    informationGain: 0.85,
    test: (t) => AUTH_SURFACE_RE.test(t) && !AUTH_POLICY_RE.test(t),
    finding: "Touches user/API/data surface without specifying auth or ownership boundaries",
    question:
      "Which caller roles or permissions are authorized, and what should unauthorized callers receive?",
  },
  {
    dimension: "unresolved_dependencies",
    weight: 0.2,
    informationGain: 0.9,
    test: (t) => UNRESOLVED_RE.test(t),
    finding: "Contains unresolved placeholders (TBD/TODO/decide later)",
    question: "Which decision resolves the TBD/TODO items before implementation begins?",
  },
];

function analyzeAmbiguitySignals(issueText: string): {
  readonly score: number;
  readonly findings: string[];
  readonly questions: ClarificationQuestion[];
} {
  let score = 0;
  const findings: string[] = [];
  const questions: ClarificationQuestion[] = [];
  for (const r of AMBIGUITY_RULES) {
    if (!r.test(issueText)) continue;
    score += r.weight;
    findings.push(r.finding);
    questions.push({
      dimension: r.dimension,
      informationGain: r.informationGain,
      question: r.question,
    });
  }
  const vagueHits = VAGUE_TERM_PATTERNS.filter((re) => re.test(issueText)).length;
  if (vagueHits > 0) {
    score += Math.min(0.3, vagueHits * 0.12);
    findings.push(
      `Contains ${vagueHits} unquantified subjective term group(s) (e.g. fast/clean/properly)`,
    );
    questions.push({
      dimension: "vague_terms",
      informationGain: 0.8,
      question:
        "What quantitative thresholds replace subjective goals (e.g. latency ms, error contract, schema)?",
    });
  }
  return { score, findings, questions };
}

/** Measures normalized issue ambiguity entropy (0..1) and synthesizes top 1–3 clarifying questions. */
export function scoreIssueAmbiguity(issueText: string, maxEntropy = 0.45): AmbiguityReport {
  const { score, findings, questions } = analyzeAmbiguitySignals(issueText);
  const entropyScore = Math.round(Math.min(1, score) * 1000) / 1000;
  const verdict = entropyScore > maxEntropy ? "ASK_CLARIFICATION" : "PROCEED";
  const topQuestions = [...questions]
    .sort((a, b) => b.informationGain - a.informationGain)
    .slice(0, 3);
  return {
    schema: 1,
    entropyScore,
    maxEntropy,
    verdict,
    findings,
    questions: verdict === "ASK_CLARIFICATION" ? topQuestions : [],
  };
}

function inferMilestoneCheck(title: string): {
  readonly checkKind: MilestoneCheckKind;
  readonly checkHint: string;
} {
  if (/\b(?:spec|z3|invariant|contract|smt)\b/i.test(title)) {
    return { checkKind: "spec", checkHint: "shipwright spec check" };
  }
  if (/\b(?:type|schema|interface|signature|compile)\b/i.test(title)) {
    return { checkKind: "typecheck", checkHint: "bun run typecheck" };
  }
  if (
    /\b(?:tests?|verif(?:y|ies|ying)|prov(?:e|es|ing)|assert(?:s|ion)?|e2e|benchmark)\b/i.test(
      title,
    )
  ) {
    return { checkKind: "test", checkHint: "bun test" };
  }
  if (/\b(?:create|add\s+file|scaffold|module|endpoint|cli)\b/i.test(title)) {
    return { checkKind: "file_exists", checkHint: "verify target module created & exported" };
  }
  return { checkKind: "diff_bound", checkHint: "verify diff stays within planned scope" };
}

/** Compiles `plan.md` steps/checklists into executable SGVR sub-goal milestones. */
export function compilePlanMilestones(planMd: string): readonly PlanMilestone[] {
  const milestones: PlanMilestone[] = [];
  for (const rawLine of planMd.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match =
      /^-\s*\[[ xX]\]\s+(\S.*)$/.exec(line) ??
      /^\d+\.\s+(\S.*)$/.exec(line) ??
      /^#{2,3}\s+Step\s+\d+[:.-]?\s+(\S.*)$/i.exec(line);
    if (!match?.[1]) continue;
    const title = match[1].trim();
    const index = milestones.length + 1;
    const { checkKind, checkHint } = inferMilestoneCheck(title);
    milestones.push({
      id: `M-${String(index).padStart(3, "0")}`,
      index,
      title,
      checkKind,
      checkHint,
      required: !/\(optional\)/i.test(title),
    });
  }
  return milestones;
}

/** Computes SGVR Skeleton Verification Rate (`passed / total`) to catch mid-run trajectory drift. */
export function evaluateSgvrSkeletonRate(
  milestones: readonly PlanMilestone[],
  outcomes: readonly MilestoneOutcome[],
  minRate = 0.85,
): SgvrEvaluation {
  const outcomeMap = new Map(outcomes.map((o) => [o.id, o.passed]));
  const failedMilestoneIds: string[] = [];
  let passedMilestones = 0;
  let requiredFailed = false;
  for (const m of milestones) {
    if (outcomeMap.get(m.id) === true) {
      passedMilestones++;
    } else {
      failedMilestoneIds.push(m.id);
      if (m.required) requiredFailed = true;
    }
  }
  const total = milestones.length;
  const skeletonVerificationRate =
    total === 0 ? 1 : Math.round((passedMilestones / total) * 1000) / 1000;
  const verdict =
    !requiredFailed && skeletonVerificationRate >= minRate ? "ON_TRACK" : "DRIFT_DETECTED";
  return {
    schema: 1,
    totalMilestones: total,
    passedMilestones,
    skeletonVerificationRate,
    verdict,
    failedMilestoneIds,
  };
}
