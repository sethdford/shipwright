import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { planCrossRepoReleaseTrain } from "../contexts/delivery";
import { planSelfHealingRemediation } from "../contexts/orchestration";
import {
  buildConcolicQueries,
  buildVerifiedExploitWitness,
  compileRefactorEquivalenceSmt2,
  evaluateShadowTraffic,
  modelCheckConcurrency,
} from "../contexts/quality";
import { solverAnswer } from "../shared/kernel/solver";

function runZ3Stdout(smt2: string): string {
  const res = spawnSync("z3", ["-in"], { input: smt2, encoding: "utf8", timeout: 15_000 });
  return res.stdout ?? "";
}

describe("Wave 2 Moonshots 6-10: Live Z3 & Autonomous Formal Engineering E2E", () => {
  test("M6 Cross-Repo Atomic Release Trains: valid DAG + Z3 UNSAT compat; rejects breaking wire removal & cycles", () => {
    const clean = planCrossRepoReleaseTrain([
      {
        repo: "proto-core",
        prNumber: 101,
        dependsOn: [],
        publishedMajor: 2,
        publishedMinor: 1,
        minDepMajor: {},
        maxDepMajor: {},
        beforeSchema: [{ name: "id", type: "string", required: true }],
        afterSchema: [
          { name: "id", type: "string", required: true },
          { name: "traceId", type: "string", required: false },
        ],
      },
      {
        repo: "api-gateway",
        prNumber: 202,
        dependsOn: ["proto-core"],
        publishedMajor: 4,
        publishedMinor: 0,
        minDepMajor: { "proto-core": 2 },
        maxDepMajor: { "proto-core": 2 },
        beforeSchema: [],
        afterSchema: [],
      },
    ]);
    expect(clean.safe).toBe(true);
    expect(clean.mergeWaves).toEqual([["proto-core"], ["api-gateway"]]);
    expect(clean.rollbackOrder).toEqual(["api-gateway", "proto-core"]);
    expect(solverAnswer(runZ3Stdout(clean.compatibilitySmt2))).toBe("unsat");

    // Hostile: breaking removal of required wire field
    const broken = planCrossRepoReleaseTrain([
      {
        repo: "proto-core",
        prNumber: 102,
        dependsOn: [],
        publishedMajor: 2,
        publishedMinor: 2,
        minDepMajor: {},
        maxDepMajor: {},
        beforeSchema: [{ name: "id", type: "string", required: true }],
        afterSchema: [],
      },
    ]);
    expect(broken.safe).toBe(false);
    expect(broken.wireViolations.length).toBeGreaterThan(0);
  });

  test("M7 Production Traffic Shadowing & Z3 Observational Equivalence: passes equivalent refactor, blocks SQL seq_scan & non-equiv", () => {
    const ok = evaluateShadowTraffic(
      [
        {
          requestId: "r1",
          route: "/api/orders",
          baselineStatus: 200,
          candidateStatus: 200,
          baselineBodyCanonical: '{"ok":true}',
          candidateBodyCanonical: '{"ok":true}',
          baselineLatencyMs: 20,
          candidateLatencyMs: 21,
          baselineSqlPlan: "index_scan",
          candidateSqlPlan: "index_only_scan",
        },
      ],
      { maxLatencyRegressionPct: 15, forbidSeqScanRegression: true, minSamples: 1 },
    );
    expect(ok.equivalent).toBe(true);
    const equivSmt = compileRefactorEquivalenceSmt2(["x"], "(* 2 (+ x 1))", "(+ (* 2 x) 2)");
    expect(solverAnswer(runZ3Stdout(equivSmt))).toBe("unsat");

    const badSql = evaluateShadowTraffic(
      [
        {
          requestId: "r2",
          route: "/api/orders",
          baselineStatus: 200,
          candidateStatus: 200,
          baselineBodyCanonical: '{"ok":true}',
          candidateBodyCanonical: '{"ok":true}',
          baselineLatencyMs: 20,
          candidateLatencyMs: 22,
          baselineSqlPlan: "index_scan",
          candidateSqlPlan: "seq_scan",
        },
      ],
      { maxLatencyRegressionPct: 15, forbidSeqScanRegression: true, minSamples: 1 },
    );
    expect(badSql.equivalent).toBe(false);
    const nonEquivSmt = compileRefactorEquivalenceSmt2(["x"], "(* 2 (+ x 1))", "(+ (* 2 x) 1)");
    expect(solverAnswer(runZ3Stdout(nonEquivSmt))).toBe("sat");
  });

  test("M8 Concolic Bug Hunter: live Z3 synthesizes concrete PoC exploit witness and refuses UNSAT false-positives", () => {
    const target = {
      targetId: "withdraw-guard",
      bugClass: "negative-balance" as const,
      vars: [
        { name: "balance", sort: "Int" as const },
        { name: "amount", sort: "Int" as const },
      ],
      pathConstraints: ["(>= balance 0)", "(>= amount 0)"],
      bugSinkConstraint: "(< (- balance amount) 0)",
    };
    const queries = buildConcolicQueries(target);
    expect(queries.length).toBe(3);
    // Branch 0: balance >= 0, amount < 0 cannot cause balance - amount < 0 => UNSAT
    const q0Out = runZ3Stdout(queries[1]?.smt2 ?? "");
    expect(buildVerifiedExploitWitness(target, q0Out)).toBeNull();

    // Direct bug-reachable target where amount > balance
    const vulnTarget = {
      ...target,
      pathConstraints: ["(>= balance 10)", "(<= amount balance)"],
    };
    const vulnQueries = buildConcolicQueries(vulnTarget);
    const satOut = runZ3Stdout(vulnQueries[1]?.smt2 ?? "");
    const witness = buildVerifiedExploitWitness(vulnTarget, satOut);
    expect(witness).not.toBeNull();
    expect(witness?.reproducible).toBe(true);
    expect(Number(witness?.concreteInputs.amount)).toBeGreaterThan(
      Number(witness?.concreteInputs.balance),
    );
  });

  test("M9 Self-Healing SRE: detects fast-burn SLO breach, ranks bisect suspect, enforces ADR-0047 human gate", () => {
    const plan = planSelfHealingRemediation(
      {
        service: "checkout",
        shortWindowBurnRate: 18.2,
        longWindowBurnRate: 7.5,
        errorBudgetRemainingPct: 12,
        failingRoute: "/checkout/pay",
        detectedAtIso: "2026-12-26T16:00:00Z",
      },
      [
        {
          sha: "aaa111",
          author: "bot",
          deployedAtIso: "2026-12-26T15:40:00Z",
          touchedServices: ["checkout"],
          touchedFiles: ["src/checkout/pay.ts"],
        },
        {
          sha: "bbb222",
          author: "dev",
          deployedAtIso: "2026-12-26T10:00:00Z",
          touchedServices: ["billing"],
          touchedFiles: ["src/billing/invoice.ts"],
        },
      ],
      { blastRadiusPct: 25, z3HotfixProved: true },
    );
    expect(plan.triggered).toBe(true);
    expect(plan.severity).toBe("fast-burn-critical");
    expect(plan.topSuspect?.sha).toBe("aaa111");
    expect(plan.requiresHumanApproval).toBe(true);
  });

  test("M10 Concurrency Model Checker: proves ordered locking safe + Z3 mutex UNSAT, catches AB-BA deadlock", () => {
    const safeRes = modelCheckConcurrency([
      {
        workerId: "w1",
        steps: [
          { op: "acquire", lock: "L1" },
          { op: "acquire", lock: "L2" },
          { op: "critical", section: "db" },
          { op: "release", lock: "L2" },
          { op: "release", lock: "L1" },
        ],
      },
      {
        workerId: "w2",
        steps: [
          { op: "acquire", lock: "L1" },
          { op: "acquire", lock: "L2" },
          { op: "critical", section: "db" },
          { op: "release", lock: "L2" },
          { op: "release", lock: "L1" },
        ],
      },
    ]);
    expect(safeRes.deadlockFree).toBe(true);
    expect(safeRes.mutualExclusionHolds).toBe(true);
    expect(solverAnswer(runZ3Stdout(safeRes.mutualExclusionSmt2))).toBe("unsat");

    const deadlockRes = modelCheckConcurrency([
      {
        workerId: "w1",
        steps: [
          { op: "acquire", lock: "L1" },
          { op: "acquire", lock: "L2" },
          { op: "release", lock: "L2" },
          { op: "release", lock: "L1" },
        ],
      },
      {
        workerId: "w2",
        steps: [
          { op: "acquire", lock: "L2" },
          { op: "acquire", lock: "L1" },
          { op: "release", lock: "L1" },
          { op: "release", lock: "L2" },
        ],
      },
    ]);
    expect(deadlockRes.deadlockFree).toBe(false);
    expect(deadlockRes.counterexampleTrace).toContain("w1:acquire(L1)");
    expect(deadlockRes.counterexampleTrace).toContain("w2:acquire(L2)");
  });
});
