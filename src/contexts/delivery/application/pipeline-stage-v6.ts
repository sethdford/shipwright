/**
 * Live v6.0 Governance & Formal Proof Artifact Helpers for Pipeline PR Stage (F2).
 * Evaluates real unified diffs through RefineAct, DecisionDiff silent-decision disclosure,
 * JADE-1 Claim-Invalidation DAG, and Dim-Factory Escalation, and parses flat/nested formal proofs.
 */
import { type AgentToolAction, verifyActionSequence } from "../../governance";
import { assessAutonomyDecision } from "../../intelligence";
import { headerPath } from "../../quality";
import { buildPipelineClaimDag, evaluateClaimDag } from "../domain/claim-dag";
import { auditDecisionDisclosure } from "../domain/decision-diff";
import { planKillFirstLadder } from "../domain/kill-first-boed";
import type { ProofReceipt, ProofV6Governance } from "../domain/proof-receipt";

interface FormalProofShape {
  solver?: string;
  backend?: string;
  proved?: number;
  contractCount?: number;
  counterexamples?: number;
  verdict?: string;
  status?: string;
  certificate?: FormalProofShape;
}

/**
 * Parses formal-proof JSON from either flat `shipwright prove` / Rattle certificates
 * OR nested `shipwright prove --synthesize` (`{ certificate: { solver, proved, ... } }`).
 */
export function parseFormalProofArtifact(raw: string): ProofReceipt["formalProof"] | undefined {
  try {
    const outer = JSON.parse(raw) as FormalProofShape;
    const p =
      outer.certificate && typeof outer.certificate === "object" ? outer.certificate : outer;
    const solver = p.solver ?? p.backend;
    const rawVerdict = p.verdict ?? p.status;
    if (!solver || !rawVerdict) return undefined;
    const verdict =
      rawVerdict === "proved"
        ? "proved"
        : rawVerdict === "counterexample" || rawVerdict === "cheating_detected"
          ? "counterexample"
          : "incomplete";
    return {
      solver,
      proved: typeof p.proved === "number" ? p.proved : (p.contractCount ?? 0),
      counterexamples: typeof p.counterexamples === "number" ? p.counterexamples : 0,
      verdict,
    };
  } catch {
    return undefined;
  }
}

export function diffToRefineActActions(diffText: string): readonly AgentToolAction[] {
  const files: { target: string; added: string[] }[] = [];
  let current: { target: string; added: string[] } | null = null;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++ ")) {
      const target = headerPath(line.slice(4));
      current = target ? { target, added: [] } : null;
      if (current) files.push(current);
      continue;
    }
    if (current && line.startsWith("+") && !line.startsWith("+++")) {
      current.added.push(line.slice(1));
    }
  }
  return files.map((f) => ({
    kind: "write",
    target: f.target,
    contentPreview: f.added.join("\n"),
    linesChanged: f.added.length,
  }));
}

export interface PipelineV6EvalInput {
  readonly diff: string;
  readonly goal: string;
  readonly formalProof?: ProofReceipt["formalProof"];
  readonly hasDigests: boolean;
  readonly appProofPassed: boolean;
  readonly testsPassed?: boolean;
  readonly diffAuditPassed?: boolean;
}

function evaluateV6ClaimDag(
  input: PipelineV6EvalInput,
  refineActClean: boolean,
  disclosureClean: boolean,
) {
  const formalOk = input.formalProof?.verdict === "proved";
  return evaluateClaimDag(
    buildPipelineClaimDag({
      diffAuditPassed: input.diffAuditPassed ?? true,
      refineActClean,
      decisionDisclosureClean: disclosureClean,
      testsPassed: input.testsPassed ?? true,
      formalProofPassed: input.formalProof ? formalOk : true,
      appProofPassed: input.appProofPassed,
    }),
  );
}

/**
 * Runs live RefineAct, DecisionDiff silent-decision disclosure, JADE-1 Claim DAG, and
 * Dim-Factory risk calibration over a pipeline PR diff. Undisclosed silent decisions
 * automatically escalate to a Dim-Factory 30s Human Decision Brief (`human_brief`).
 */
export function evaluatePipelineV6Governance(input: PipelineV6EvalInput): ProofV6Governance {
  const actions = diffToRefineActActions(input.diff);
  const seq = verifyActionSequence(actions);
  const violations = seq.verdicts
    .filter((v) => v.decision !== "allow")
    .map((v) => `${v.ruleId}: ${v.reason}`);
  const disclosure = auditDecisionDisclosure(input.diff, input.goal);
  const decision = assessAutonomyDecision({
    title: input.goal || "Pipeline PR",
    filesChanged: actions.length,
    linesChanged: actions.reduce((s, a) => s + (a.linesChanged ?? 0), 0),
    touchesProtectedSurface: seq.verdicts.some((v) => v.ruleId === "protected-path-write"),
    openAmbiguities: disclosure.undisclosedSummaries,
    formalProofPassed: input.formalProof?.verdict === "proved",
    twinReplayPassed: input.appProofPassed,
    refineActClean: seq.clean,
    signedReceipt: input.hasDigests,
  });
  const dag = evaluateV6ClaimDag(input, seq.clean, disclosure.clean);
  const boed = planKillFirstLadder();
  return {
    refineActClean: seq.clean,
    refineActViolations: violations,
    autonomyTier: decision.tier,
    autonomyRiskScore: decision.compositeRiskScore,
    ...(decision.humanBrief ? { humanBriefHeadline: decision.humanBrief.headline } : {}),
    undisclosedDecisions: disclosure.undisclosedSummaries,
    claimDagTrustPct: dag.trustScorePct,
    taintedClaims: dag.taintedClaims,
    boedSavingsPct: boed.expectedSavingsPct,
    boedOrder: boed.steps.map((s) => s.id),
  };
}
