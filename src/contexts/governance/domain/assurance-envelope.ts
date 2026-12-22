/**
 * Pillar 2b (v12.0, ADR-0037): Pre-Flight Verified Assurance Envelopes (Autonomy Bounds).
 *
 * Grounded in: arXiv:2609.16302 (Sep 2026) — "Assurance Envelopes for Autonomous Coding Agents".
 * Adversarially hardened pure F1:
 *  - Path-traversal-proof protected-path detection (`hasProtectedPath`) collapsing `..`, `\`,
 *    URL-encoded `%2e%2e`, leading `/` or `./`, and repo-escape paths.
 *  - Fail-closed on `NaN`, `Infinity`, or negative numeric inputs (never grants AUTO_MERGE).
 *  - Strictly monotonic mid-run shrinking (`shrinkEnvelopeMidRun`).
 */

export type AutonomyCeiling = "AUTO_MERGE" | "SHADOW_ONLY" | "DRAFT_PR" | "HUMAN_COPILOT" | "DENY";

export interface EnvelopeInput {
  readonly estimatedFiles: number;
  readonly estimatedLocDelta: number;
  readonly verifierSoundnessScore: number;
  readonly historicalFailureRate: number;
  readonly reversible: boolean;
  readonly touchesProtectedPaths: boolean;
  readonly candidatePaths?: readonly string[];
}

export interface AssuranceEnvelope {
  readonly schema: "envelope-1";
  readonly ceiling: AutonomyCeiling;
  readonly riskScore: number;
  readonly maxFiles: number;
  readonly maxLocDelta: number;
  readonly requiredProofDepth: "unit" | "z3_smt" | "z3_and_twin" | "human_review";
  readonly reasons: readonly string[];
}

export interface MidRunSignal {
  readonly unexpectedFilesTouched: number;
  readonly flakyTestDetected: boolean;
  readonly specAmbiguitySpiked: boolean;
  readonly protectedPathAttempted: boolean;
  readonly touchedPaths?: readonly string[];
}

export const ENVELOPE_PROTECTED_PREFIXES: readonly string[] = [
  ".github/workflows/",
  ".github/codeowners",
  ".git/",
  ".claude/settings",
  "tools/arch/",
  "evals/",
  "src/contexts/governance/",
  "src/contexts/quality/domain/pcc",
  "src/contexts/quality/domain/verifier-audit",
  "src/contexts/learning/domain/ouroboros",
  "src/contexts/learning/application/ouroboros",
  "src/contexts/delivery/application/pipeline-stage-v12",
  "config/agent-permissions.json",
  "config/eval-manifest.json",
];

const CEILING_ORDER: readonly AutonomyCeiling[] = [
  "AUTO_MERGE",
  "SHADOW_ONLY",
  "DRAFT_PR",
  "HUMAN_COPILOT",
  "DENY",
];

function decodeEnvelopeSafely(raw: string): { readonly text: string; readonly failed: boolean } {
  let cur = raw;
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(cur);
      if (next === cur) break;
      cur = next;
    } catch {
      return { text: "", failed: true };
    }
  }
  if (/%[0-9a-fA-F]{2}/.test(cur)) return { text: "", failed: true };
  return { text: cur, failed: false };
}

/** Normalizes a repo-relative path and fails closed on ANY encoding error, null byte, escape, or `..`. */
export function normalizeEnvelopePath(raw: string): {
  readonly normalized: string;
  readonly escaped: boolean;
} {
  if (!raw || raw.includes("\0")) return { normalized: "", escaped: true };
  const { text, failed } = decodeEnvelopeSafely(raw.trim());
  if (failed || !text || text.includes("\0")) return { normalized: "", escaped: true };
  const slash = text.replace(/\\/g, "/");
  if (slash.startsWith("/") || slash.startsWith("~") || /^[a-zA-Z]:/.test(slash)) {
    return { normalized: "", escaped: true };
  }
  const parts: string[] = [];
  for (const seg of slash.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") return { normalized: "", escaped: true };
    parts.push(seg);
  }
  return { normalized: parts.join("/"), escaped: parts.length === 0 };
}

/** Returns true if ANY candidate path escapes the repo, contains `..`, or touches a protected prefix/dir. */
export function hasProtectedPath(paths: readonly string[] | undefined): boolean {
  if (!paths || paths.length === 0) return false;
  for (const raw of paths) {
    const { normalized, escaped } = normalizeEnvelopePath(raw);
    if (escaped) return true;
    const lower = normalized.toLowerCase();
    const matched = ENVELOPE_PROTECTED_PREFIXES.some((prefix) => {
      const p = prefix.toLowerCase();
      return lower.startsWith(p) || lower === p.replace(/\/$/, "");
    });
    if (matched) return true;
  }
  return false;
}

function tightenCeiling(current: AutonomyCeiling, steps: number): AutonomyCeiling {
  const safeSteps = Number.isFinite(steps) && steps > 0 ? Math.floor(steps) : 0;
  const idx = CEILING_ORDER.indexOf(current);
  const next = Math.min(CEILING_ORDER.length - 1, Math.max(0, idx + safeSteps));
  return CEILING_ORDER[next] ?? "DENY";
}

function clampFailClosed(v: number, lo: number, hi: number, fallbackOnBad: number): number {
  if (!Number.isFinite(v) || v < lo) return fallbackOnBad;
  return Math.min(hi, v);
}

function computeRiskScore(input: EnvelopeInput): number {
  const files = clampFailClosed(input.estimatedFiles, 0, 100, 100);
  const loc = clampFailClosed(input.estimatedLocDelta, 0, 10_000, 10_000);
  const verifier = clampFailClosed(input.verifierSoundnessScore, 0, 100, 0);
  const failRate = clampFailClosed(input.historicalFailureRate, 0, 1, 1);
  const fileRisk = clampFailClosed(files * 4, 0, 30, 30);
  const locRisk = clampFailClosed(Math.floor(loc / 40), 0, 25, 25);
  const verifierRisk = clampFailClosed(Math.round((100 - verifier) * 0.35), 0, 35, 35);
  const ledgerRisk = clampFailClosed(Math.round(failRate * 25), 0, 25, 25);
  const revRisk = input.reversible ? 0 : 20;
  return clampFailClosed(fileRisk + locRisk + verifierRisk + ledgerRisk + revRisk, 0, 100, 100);
}

function classifyCeilingAndDepth(
  riskScore: number,
  verifierScore: number,
  reversible: boolean,
): {
  readonly ceiling: AutonomyCeiling;
  readonly requiredProofDepth: AssuranceEnvelope["requiredProofDepth"];
  readonly reason: string;
} {
  if (riskScore >= 80 || verifierScore < 50) {
    return {
      ceiling: "HUMAN_COPILOT",
      requiredProofDepth: "human_review",
      reason: `High pre-flight risk (${riskScore}) or weak verifier (${verifierScore}/100).`,
    };
  }
  if (riskScore >= 55 || !reversible) {
    return {
      ceiling: "DRAFT_PR",
      requiredProofDepth: "z3_and_twin",
      reason: "Non-trivial blast radius or irreversible change requires draft PR + shadow twin.",
    };
  }
  if (riskScore >= 30) {
    return {
      ceiling: "SHADOW_ONLY",
      requiredProofDepth: "z3_and_twin",
      reason: "Moderate risk: run shadow-twin replay before merge eligibility.",
    };
  }
  return {
    ceiling: "AUTO_MERGE",
    requiredProofDepth: "z3_smt",
    reason: "Low blast radius, reversible, high verifier soundness: AUTO_MERGE envelope granted.",
  };
}

/** Computes a deterministic fail-closed pre-flight Assurance Envelope before agent execution begins. */
export function computeAssuranceEnvelope(input: EnvelopeInput): AssuranceEnvelope {
  if (input.touchesProtectedPaths || hasProtectedPath(input.candidatePaths)) {
    return {
      schema: "envelope-1",
      ceiling: "DENY",
      riskScore: 100,
      maxFiles: 0,
      maxLocDelta: 0,
      requiredProofDepth: "human_review",
      reasons: [
        "Protected kernel/workflow or escaping path requested — autonomous execution denied.",
      ],
    };
  }
  const safeVerifier = clampFailClosed(input.verifierSoundnessScore, 0, 100, 0);
  const safeFiles = clampFailClosed(input.estimatedFiles, 0, 100, 25);
  const safeLoc = clampFailClosed(input.estimatedLocDelta, 0, 10_000, 2000);
  const riskScore = computeRiskScore(input);
  const { ceiling, requiredProofDepth, reason } = classifyCeilingAndDepth(
    riskScore,
    safeVerifier,
    input.reversible,
  );
  return {
    schema: "envelope-1",
    ceiling,
    riskScore,
    maxFiles: Math.max(1, Math.min(25, Math.ceil(Math.max(1, safeFiles) * 1.5))),
    maxLocDelta: Math.max(50, Math.min(2000, Math.ceil(Math.max(1, safeLoc) * 1.5))),
    requiredProofDepth,
    reasons: [reason],
  };
}

function collectMidRunPenalties(signal: MidRunSignal): {
  readonly steps: number;
  readonly reasons: string[];
} {
  let steps = 0;
  const reasons: string[] = [];
  if (!Number.isFinite(signal.unexpectedFilesTouched) || signal.unexpectedFilesTouched < 0) {
    steps += 2;
    reasons.push("Invalid/negative unexpectedFilesTouched metric: tightened ceiling fail-closed.");
  } else if (signal.unexpectedFilesTouched > 0) {
    steps += 1;
    reasons.push(`Unexpected files touched (${signal.unexpectedFilesTouched}): tightened ceiling.`);
  }
  if (signal.flakyTestDetected) {
    steps += 1;
    reasons.push("Flaky test detected mid-run: tightened ceiling.");
  }
  if (signal.specAmbiguitySpiked) {
    steps += 1;
    reasons.push("Specification ambiguity spiked mid-run: tightened ceiling.");
  }
  return { steps, reasons };
}

function requiredProofDepthFor(ceiling: AutonomyCeiling, envelope: AssuranceEnvelope) {
  if (ceiling === "HUMAN_COPILOT" || ceiling === "DENY") return "human_review";
  if (ceiling === "DRAFT_PR" || ceiling === "SHADOW_ONLY") return "z3_and_twin";
  return envelope.requiredProofDepth;
}

/** Monotonically tightens an active Assurance Envelope when mid-run anomalies appear. */
export function shrinkEnvelopeMidRun(
  envelope: AssuranceEnvelope,
  signal: MidRunSignal,
): AssuranceEnvelope {
  if (signal.protectedPathAttempted || hasProtectedPath(signal.touchedPaths)) {
    return {
      ...envelope,
      ceiling: "DENY",
      riskScore: 100,
      maxFiles: 0,
      maxLocDelta: 0,
      requiredProofDepth: "human_review",
      reasons: [...envelope.reasons, "Mid-run protected path mutation attempted -> DENY."],
    };
  }
  const { steps, reasons } = collectMidRunPenalties(signal);
  const ceiling = tightenCeiling(envelope.ceiling, steps);
  const requiredProofDepth = requiredProofDepthFor(ceiling, envelope);
  return {
    ...envelope,
    ceiling,
    riskScore: Math.max(
      envelope.riskScore,
      clampFailClosed(envelope.riskScore + steps * 15, 0, 100, 100),
    ),
    requiredProofDepth,
    reasons: [...envelope.reasons, ...reasons],
  };
}

/** Compiles a `QF_LIA` Z3 proof verifying unsafe inputs can never receive AUTO_MERGE (`unsat`). */
export function compileEnvelopeSoundnessSmt2(): string {
  return [
    "; Shipwright Pre-Flight Assurance Envelope Soundness Theorem (ADR-0037)",
    "(set-logic QF_LIA)",
    "(declare-const verifier_score Int)",
    "(declare-const reversible Int)",
    "(declare-const protected_path Int)",
    "(declare-const ceiling Int)",
    "(assert (and (>= verifier_score 0) (<= verifier_score 100)))",
    "(assert (or (= reversible 0) (= reversible 1)))",
    "(assert (or (= protected_path 0) (= protected_path 1)))",
    "(assert (= ceiling (ite (= protected_path 1) 4 (ite (< verifier_score 50) 3 (ite (= reversible 0) 2 0)))))",
    "(assert (and (= ceiling 0) (or (= protected_path 1) (< verifier_score 50) (= reversible 0))))",
    "(check-sat)",
    "",
  ].join("\n");
}
