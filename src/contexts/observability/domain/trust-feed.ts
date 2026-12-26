/**
 * Moonshot 20 (ADR-0073): Live Cryptographic Trust & Continuous Compliance Feed.
 *
 * Recomputes all counts, 64-hex roots, bounded defectEscapeRatePct [0, 5], and postureVerified
 * from raw fields during verification (never trusting self-reported posture or counts), and
 * uses JSON canonical framing to prevent delimiter collisions.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";

export type ComplianceFramework = "SOC2" | "ISO-27001" | "FedRAMP" | "HIPAA";

export interface ControlAttestation {
  readonly framework: ComplianceFramework;
  readonly controlId: string;
  readonly status: "pass" | "fail";
  readonly evidenceDigest: string;
}

export interface TrustFeedInput {
  readonly org: string;
  readonly repo: string;
  readonly version: string;
  readonly generatedAtIso: string;
  readonly c2spCheckpointRoot: string;
  readonly witnessQuorumMet: boolean;
  readonly starkTraceRoot: string;
  readonly doraGrade: "Elite" | "High" | "Medium" | "Low";
  readonly defectEscapeRatePct: number;
  readonly controls: readonly ControlAttestation[];
}

export interface SignedTrustFeedSnapshot {
  readonly schema: "shipwright-trust-feed-v1";
  readonly org: string;
  readonly repo: string;
  readonly version: string;
  readonly generatedAtIso: string;
  readonly c2spCheckpointRoot: string;
  readonly witnessQuorumMet: boolean;
  readonly starkTraceRoot: string;
  readonly doraGrade: TrustFeedInput["doraGrade"];
  readonly defectEscapeRatePct: number;
  readonly controlsPassed: number;
  readonly controlsTotal: number;
  readonly controls: readonly ControlAttestation[];
  readonly postureVerified: boolean;
  readonly feedDigest: string;
}

export interface TrustFeedVerifyResult {
  readonly verified: boolean;
  readonly violations: readonly string[];
}

const SHA256_RE = /^[0-9a-f]{64}$/;

function computeFeedDigest(s: Omit<SignedTrustFeedSnapshot, "feedDigest">): string {
  return sha256Hex(
    JSON.stringify([
      s.schema,
      s.org,
      s.repo,
      s.version,
      s.generatedAtIso,
      s.c2spCheckpointRoot,
      s.witnessQuorumMet,
      s.starkTraceRoot,
      s.doraGrade,
      s.defectEscapeRatePct,
      s.controlsPassed,
      s.controlsTotal,
      s.controls,
      s.postureVerified,
    ]),
  );
}

function evaluatePosture(
  input: Pick<
    TrustFeedInput,
    | "witnessQuorumMet"
    | "c2spCheckpointRoot"
    | "starkTraceRoot"
    | "defectEscapeRatePct"
    | "controls"
  >,
) {
  const controlsTotal = input.controls.length;
  const controlsPassed = input.controls.filter(
    (c) => c.status === "pass" && SHA256_RE.test(c.evidenceDigest),
  ).length;
  const escapeValid =
    Number.isFinite(input.defectEscapeRatePct) &&
    input.defectEscapeRatePct >= 0 &&
    input.defectEscapeRatePct <= 5;
  const postureVerified =
    input.witnessQuorumMet &&
    SHA256_RE.test(input.c2spCheckpointRoot) &&
    SHA256_RE.test(input.starkTraceRoot) &&
    controlsTotal > 0 &&
    controlsPassed === controlsTotal &&
    escapeValid;
  return { controlsTotal, controlsPassed, escapeValid, postureVerified };
}

export function buildTrustFeedSnapshot(input: TrustFeedInput): SignedTrustFeedSnapshot {
  const { controlsTotal, controlsPassed, postureVerified } = evaluatePosture(input);
  const body: Omit<SignedTrustFeedSnapshot, "feedDigest"> = {
    schema: "shipwright-trust-feed-v1",
    org: input.org,
    repo: input.repo,
    version: input.version,
    generatedAtIso: input.generatedAtIso,
    c2spCheckpointRoot: input.c2spCheckpointRoot,
    witnessQuorumMet: input.witnessQuorumMet,
    starkTraceRoot: input.starkTraceRoot,
    doraGrade: input.doraGrade,
    defectEscapeRatePct: input.defectEscapeRatePct,
    controlsPassed,
    controlsTotal,
    controls: input.controls,
    postureVerified,
  };
  return { ...body, feedDigest: computeFeedDigest(body) };
}

export function verifyTrustFeedSnapshot(snapshot: SignedTrustFeedSnapshot): TrustFeedVerifyResult {
  const violations: string[] = [];
  if (snapshot.schema !== "shipwright-trust-feed-v1") violations.push("Invalid trust feed schema");
  const { feedDigest, ...body } = snapshot;
  if (computeFeedDigest(body) !== feedDigest) {
    violations.push("Trust feed canonical digest mismatch (tampered payload)");
  }
  const recomputed = evaluatePosture(snapshot);
  if (
    snapshot.controlsTotal !== recomputed.controlsTotal ||
    snapshot.controlsPassed !== recomputed.controlsPassed
  ) {
    violations.push("Self-reported control counts disagree with controls[]");
  }
  if (!recomputed.escapeValid) violations.push("defectEscapeRatePct must be finite in [0, 5]");
  if (!snapshot.witnessQuorumMet) violations.push("Witness quorum not met");
  if (!recomputed.postureVerified || !snapshot.postureVerified) {
    violations.push("Recomputed trust feed posture is not verified");
  }
  return { verified: violations.length === 0, violations };
}
