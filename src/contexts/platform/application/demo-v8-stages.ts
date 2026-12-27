import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { checkReceiptSeal } from "../../../shared/kernel/receipt-seal";
import {
  computeSelectiveEconomics,
  decideSelectiveVerification,
  rankCandidateActionsTwoStage,
} from "../../delivery";
import { compileTracesToBehavioralRules } from "../../learning";
import type { DemoStageResult } from "../domain/demo";
import { timedStage } from "./demo-stage";

const SELECTIVE_DEMO_STEP = {
  id: "step-sec",
  kind: "edit" as const,
  targetPaths: ["src/contexts/governance/domain/auth.ts"],
  linesDeleted: 8,
  touchesPublicApi: true,
  afterTestFailure: true,
  summary: "Harden token verify",
};

const SELECTIVE_DEMO_CANDIDATES = [
  {
    id: "bad",
    kind: "edit" as const,
    targetPaths: ["src/auth.ts"],
    linesDeleted: 2,
    touchesPublicApi: false,
    afterTestFailure: true,
    summary: "Breaks tests",
    testsPassing: false,
  },
  {
    id: "good",
    kind: "edit" as const,
    targetPaths: ["src/auth.ts"],
    linesDeleted: 4,
    touchesPublicApi: false,
    afterTestFailure: true,
    summary: "Clean fix",
    testsPassing: true,
    specAlignmentScore: 0.95,
  },
];

export async function stageV8SelectiveVerifier(): Promise<DemoStageResult> {
  return timedStage(
    "v8-selective",
    "v8 SWE-Verifier Selective Step Gate (<5% Micro-Branch)",
    async () => {
      const dec = decideSelectiveVerification(SELECTIVE_DEMO_STEP, {
        totalSteps: 50,
        verifiedSteps: 1,
      });
      const ranked = rankCandidateActionsTwoStage(SELECTIVE_DEMO_CANDIDATES, {
        afterTestFailure: true,
        touchesSecurity: true,
      });
      const econ = computeSelectiveEconomics(100, 4, 3, 4.19);
      const passed =
        dec.shouldBranch && ranked.winner?.id === "good" && econ.selectiveCostMultiplier <= 1.1;
      return {
        passed,
        detail: `branch=${dec.branchCount}x winner=${ranked.winner?.id ?? "none"} cost=${econ.selectiveCostMultiplier}x vs ${econ.bestOfNCostMultiplier}x (${econ.costSavingsPct}% saved)`,
      };
    },
  );
}

export async function stageV8SocraticAndSeal(ws: WorkspaceStore): Promise<DemoStageResult> {
  return timedStage("v8-socratic-seal", "v8 Socratic Trace Rules + Sealed Receipt", async () => {
    const compiled = compileTracesToBehavioralRules([
      {
        traceId: "demo-1",
        source: "cegar",
        category: "spec-weakening",
        summary: "Relaxed quota ceiling",
        offendingPattern: "limit > 100",
        targetPath: "src/quota.ts",
        severity: "critical",
      },
    ]);
    const digest = "a".repeat(64);
    const seal = await ws.receiptKeys?.seal("pipeline-receipt", digest);
    const good = await checkReceiptSeal(ws.receiptKeys, "pipeline-receipt", digest, seal);
    const other = "b".repeat(64);
    const tampered = await checkReceiptSeal(ws.receiptKeys, "pipeline-receipt", other, seal);
    return {
      passed: compiled.uniqueRules === 1 && good.trusted && !tampered.trusted,
      detail: `socraticRules=${compiled.uniqueRules} | ${good.reason} Changed receipt rejected=${!tampered.trusted}`,
    };
  });
}
