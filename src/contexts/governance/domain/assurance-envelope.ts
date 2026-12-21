/**
 * Pillar 2b (v12.0, ADR-0037): Pre-Flight Verified Assurance Envelopes (Autonomy Bounds).
 *
 * Grounded in: arXiv:2609.16302 (Sep 2026) — "Assurance Envelopes for Autonomous Coding Agents".
 * Pure F1 (zero I/O): computes a pre-flight autonomy bound before burning tokens and monotonically
 * shrinks it mid-run when unexpected files, ambiguity, or flakiness occur.
 */

export type AutonomyCeiling = "AUTO_MERGE" | "SHADOW_ONLY" | "DRAFT_PR" | "HUMAN_COPILOT" | "DENY";

export interface EnvelopeInput {
  readonly estimatedFiles: number;
  readonly estimatedLocDelta: number;
  readonly verifierSoundnessScore: number;
  readonly historicalFailureRate: number;
  readonly reversible: boolean;
  readonly touchesProtectedPaths: boolean;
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
}

const CEILING_ORDER: readonly AutonomyCeiling[] = [
  "AUTO_MERGE",
  "SHADOW_ONLY",
  "DRAFT_PR",
  "HUMAN_COPILOT",
  "DENY",
];

function tightenCeiling(current: AutonomyCeiling, steps: number): AutonomyCeiling {
  const idx = CEILING_ORDER.indexOf(current);
  const next = Math.min(CEILING_ORDER.length - 1, Math.max(0, idx + steps));
  return CEILING_ORDER[next] ?? "DENY";
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return hi;
  return Math.max(lo, Math.min(hi, v));
}

function computeRiskScore(input: EnvelopeInput): number {
  const fileRisk = clamp(input.estimatedFiles * 4, 0, 30);
  const locRisk = clamp(Math.floor(input.estimatedLocDelta / 40), 0, 25);
  const verifierRisk = clamp(Math.round((100 - input.verifierSoundnessScore) * 0.35), 0, 35);
  const ledgerRisk = clamp(Math.round(input.historicalFailureRate * 25), 0, 25);
  const revRisk = input.reversible ? 0 : 20;
  return clamp(fileRisk + locRisk + verifierRisk + ledgerRisk + revRisk, 0, 100);
}

function classifyCeilingAndDepth(
  riskScore: number,
  input: EnvelopeInput,
): {
  readonly ceiling: AutonomyCeiling;
  readonly requiredProofDepth: AssuranceEnvelope["requiredProofDepth"];
  readonly reason: string;
} {
  if (riskScore >= 80 || input.verifierSoundnessScore < 50) {
    return {
      ceiling: "HUMAN_COPILOT",
      requiredProofDepth: "human_review",
      reason: `High pre-flight risk (${riskScore}) or weak verifier (${input.verifierSoundnessScore}/100).`,
    };
  }
  if (riskScore >= 55 || !input.reversible) {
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

/** Computes a deterministic pre-flight Assurance Envelope before agent execution begins. */
export function computeAssuranceEnvelope(input: EnvelopeInput): AssuranceEnvelope {
  if (input.touchesProtectedPaths) {
    return {
      schema: "envelope-1",
      ceiling: "DENY",
      riskScore: 100,
      maxFiles: 0,
      maxLocDelta: 0,
      requiredProofDepth: "human_review",
      reasons: ["Protected kernel/workflow paths requested — autonomous execution denied."],
    };
  }
  const riskScore = computeRiskScore(input);
  const { ceiling, requiredProofDepth, reason } = classifyCeilingAndDepth(riskScore, input);
  return {
    schema: "envelope-1",
    ceiling,
    riskScore,
    maxFiles: Math.max(1, Math.min(25, Math.ceil(input.estimatedFiles * 1.5))),
    maxLocDelta: Math.max(50, Math.min(2000, Math.ceil(input.estimatedLocDelta * 1.5))),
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
  if (signal.unexpectedFilesTouched > 0) {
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

/** Monotonically tightens an active Assurance Envelope when mid-run anomalies appear. */
export function shrinkEnvelopeMidRun(
  envelope: AssuranceEnvelope,
  signal: MidRunSignal,
): AssuranceEnvelope {
  if (signal.protectedPathAttempted) {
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
  const requiredProofDepth =
    ceiling === "HUMAN_COPILOT" || ceiling === "DENY"
      ? "human_review"
      : ceiling === "DRAFT_PR" || ceiling === "SHADOW_ONLY"
        ? "z3_and_twin"
        : envelope.requiredProofDepth;
  return {
    ...envelope,
    ceiling,
    riskScore: clamp(envelope.riskScore + steps * 15, 0, 100),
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
