import { describe, expect, test } from "bun:test";
import { synthesizeAutoSpecRepair } from "./autospec-fix";
import { evaluateClaimGate } from "./claim-gate-b1-b8";
import { detectSpecSatisficing } from "./spec-satisficing";
import { classifyStatementProbe } from "./statement-probe";
import { compileSpecToVir } from "./verification-ir";

describe("autospec-fix deterministic witness synthesis & contract repair (v13.0 Pillar 5)", () => {
  test("synthesizes witnesses, repair patches, and CEGAR bullets for VACUOUS specs and satisficing shortcuts", () => {
    const spec =
      'Precondition: retries >= 10\nPrecondition: retries <= 2\nPostcondition: retries <= 3\nCreate a retryable webhook dispatch. Examples: "order-alpha-99", "customer-beta-42".';
    const diff =
      '+++ b/src/d.ts\n+export function d(id: string){ if (id === "order-alpha-99") return 1; if (id === "customer-beta-42") return 2; return 0; }';
    const probe = classifyStatementProbe({
      preconditionCount: 2,
      goalCount: 1,
      antecedent: "unsat",
      goalWithAntecedent: "unsat",
      negatedGoalWithAntecedent: "unsat",
    });
    const satisficing = detectSpecSatisficing(spec, diff);
    const vir = compileSpecToVir(spec, "BrokenContract");
    const plan = synthesizeAutoSpecRepair({ probe, satisficing, vir });

    expect(plan.needsRepair).toBe(true);
    expect(plan.witnesses.some((w) => w.id === "W-PROBE-VACUOUS")).toBe(true);
    expect(plan.witnesses.some((w) => w.source === "satisficing")).toBe(true);
    expect(plan.witnesses.some((w) => w.source === "vir_boundary")).toBe(true);
    expect(plan.repairs.some((r) => r.target === "spec")).toBe(true);
    expect(plan.repairs.some((r) => r.target === "implementation")).toBe(true);
    expect(plan.cegarBullets.length).toBeGreaterThanOrEqual(3);
  });

  test("synthesizes registry repair patches for B1-B8 claim gate violations", () => {
    const claimGate = evaluateClaimGate({
      permittedAxioms: ["propext", "sorryAx"],
      requiredStatementFiles: ["Core.lean"],
      lockedFileHashes: { "Core.lean": "a".repeat(64) },
      currentFileHashes: { "Core.lean": "a".repeat(64) },
      layerStatuses: { lock: "PASS", names: "PASS", comparator: "NOT_RUN", probe: "PASS" },
    });
    const plan = synthesizeAutoSpecRepair({ claimGate });
    expect(plan.needsRepair).toBe(true);
    expect(plan.repairs.every((r) => r.target === "registry")).toBe(true);
    expect(plan.witnesses.some((w) => w.id.includes("B1"))).toBe(true);
    expect(plan.witnesses.some((w) => w.id.includes("B6"))).toBe(true);
  });

  test("returns clean empty plan when probe and contract are sound", () => {
    const probe = classifyStatementProbe({
      preconditionCount: 1,
      goalCount: 1,
      antecedent: "sat",
      goalWithAntecedent: "sat",
      negatedGoalWithAntecedent: "sat",
    });
    const plan = synthesizeAutoSpecRepair({ probe });
    expect(plan.needsRepair).toBe(false);
    expect(plan.witnesses).toEqual([]);
    expect(plan.repairs).toEqual([]);
  });
});
