/**
 * Shipwright v19.0 (ADR-0073): Wave 2 demo checks (M06-M10).
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { provesUnsat, runZ3 } from "../../../shared/kernel/solver";
import { planCrossRepoReleaseTrain } from "../../delivery";
import { planSelfHealingRemediation } from "../../orchestration";
import {
  buildConcolicQueries,
  buildVerifiedExploitWitness,
  compileRefactorEquivalenceSmt2,
  evaluateShadowTraffic,
  modelCheckConcurrency,
} from "../../quality";
import type { MoonshotCheckResult } from "./moonshots-w1";

async function checkM06(ws: WorkspaceStore): Promise<MoonshotCheckResult> {
  const idField = [{ name: "id", type: "string", required: true }];
  const train = planCrossRepoReleaseTrain([
    {
      repo: "core",
      prNumber: 1,
      dependsOn: [],
      publishedMajor: 2,
      publishedMinor: 0,
      minDepMajor: {},
      maxDepMajor: {},
      beforeSchema: idField,
      afterSchema: idField,
    },
    {
      repo: "web",
      prNumber: 2,
      dependsOn: ["core"],
      publishedMajor: 1,
      publishedMinor: 0,
      minDepMajor: { core: 2 },
      maxDepMajor: { core: 2 },
      beforeSchema: [],
      afterSchema: [],
    },
  ]);
  const ok = train.safe && (await provesUnsat(ws, train.compatibilitySmt2));
  return {
    id: "M06",
    wave: 2,
    name: "Cross-Repo Release Trains",
    passed: ok,
    detail: `waves=${train.mergeWaves.length}`,
  };
}

async function checkM07(ws: WorkspaceStore): Promise<MoonshotCheckResult> {
  const sample = {
    requestId: "r1",
    route: "/ok",
    baselineStatus: 200,
    candidateStatus: 200,
    baselineBodyCanonical: "{}",
    candidateBodyCanonical: "{}",
    baselineLatencyMs: 10,
    candidateLatencyMs: 11,
  };
  const shad = evaluateShadowTraffic([sample], {
    maxLatencyRegressionPct: 20,
    forbidSeqScanRegression: true,
    minSamples: 1,
  });
  const smt = compileRefactorEquivalenceSmt2(["x"], "(* 2 (+ x 1))", "(+ (* 2 x) 2)");
  const ok = shad.equivalent && (await provesUnsat(ws, smt));
  return {
    id: "M07",
    wave: 2,
    name: "Shadow Traffic & Equiv",
    passed: ok,
    detail: `samples=${shad.sampleCount}`,
  };
}

async function checkM08(ws: WorkspaceStore): Promise<MoonshotCheckResult> {
  const target = {
    targetId: "withdraw",
    bugClass: "negative-balance" as const,
    vars: [
      { name: "balance", sort: "Int" as const },
      { name: "amount", sort: "Int" as const },
    ],
    pathConstraints: ["(>= balance 10)", "(<= amount balance)"],
    bugSinkConstraint: "(< (- balance amount) 0)",
  };
  const q1 = buildConcolicQueries(target)[1]?.smt2 ?? "";
  const w = buildVerifiedExploitWitness(target, (await runZ3(ws, q1)).stdout);
  return {
    id: "M08",
    wave: 2,
    name: "Concolic Bug Hunter",
    passed: w !== null,
    detail: `witness=${w ? "found" : "none"}`,
  };
}

function checkM09(): MoonshotCheckResult {
  const burn = {
    service: "api",
    shortWindowBurnRate: 16,
    longWindowBurnRate: 7,
    errorBudgetRemainingPct: 10,
    failingRoute: "/pay",
    detectedAtIso: "2026-12-26T16:00:00Z",
  };
  const commits = [
    {
      sha: "abc",
      author: "bot",
      deployedAtIso: "2026-12-26T15:50:00Z",
      touchedServices: ["api"],
      touchedFiles: ["pay.ts"],
    },
  ];
  const m9 = planSelfHealingRemediation(burn, commits, {
    blastRadiusPct: 20,
    z3HotfixProved: true,
  });
  return {
    id: "M09",
    wave: 2,
    name: "Self-Healing SRE",
    passed: m9.triggered && m9.requiresHumanApproval,
    detail: `action=${m9.action}`,
  };
}

async function checkM10(ws: WorkspaceStore): Promise<MoonshotCheckResult> {
  const steps = [
    { op: "acquire", lock: "L1" },
    { op: "critical", section: "s" },
    { op: "release", lock: "L1" },
  ] as const;
  const m10 = modelCheckConcurrency([
    { workerId: "w1", steps },
    { workerId: "w2", steps },
  ]);
  const ok =
    m10.deadlockFree &&
    m10.mutualExclusionHolds &&
    (await provesUnsat(ws, m10.mutualExclusionSmt2));
  return {
    id: "M10",
    wave: 2,
    name: "Concurrency Model Checker",
    passed: ok,
    detail: `states=${m10.statesExplored}`,
  };
}

export async function runWave2Checks(ws: WorkspaceStore): Promise<MoonshotCheckResult[]> {
  return [
    await checkM06(ws),
    await checkM07(ws),
    await checkM08(ws),
    checkM09(),
    await checkM10(ws),
  ];
}
