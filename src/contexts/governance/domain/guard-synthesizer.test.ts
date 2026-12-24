import { describe, expect, test } from "bun:test";
import {
  type LockedGuardContract,
  parseGuardProofResult,
  synthesizeVerifiedGuard,
} from "./guard-synthesizer";

const BILLING_CONTRACT: LockedGuardContract = {
  id: "billing_payout_v1",
  name: "Billing Payout Guard",
  maxSpendCents: 50_000,
  allowedRoleIds: [1, 2],
  forbiddenPiiFields: ["ssn", "tax_id"],
  requireSignedFence: true,
};

describe("Machine-Checked Synthesized Runtime Guards (arXiv:2612.19882)", () => {
  test("synthesizes standalone TS guard + Z3 QF_LIA soundness proof and parses unsat/sat verdicts", () => {
    const bundle = synthesizeVerifiedGuard(BILLING_CONTRACT);
    expect(bundle.guardFunctionName).toBe("evaluateGuard_billing_payout_v1");
    expect(bundle.tsGuardSource).toContain("ALLOWED_ROLES");
    expect(bundle.tsGuardSource).toContain("FORBIDDEN_PII");
    expect(bundle.smt2SoundnessProof).toContain("(assert (and (not contract_ok) guard_allows))");
    expect(parseGuardProofResult(BILLING_CONTRACT.id, "unsat\n").verdict).toBe(
      "PROVED_BYPASS_FREE",
    );
    expect(parseGuardProofResult(BILLING_CONTRACT.id, "sat\n").verdict).toBe(
      "COUNTEREXAMPLE_FOUND",
    );
  });
});
