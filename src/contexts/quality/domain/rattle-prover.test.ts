import { describe, expect, test } from "bun:test";
import {
  auditRattleDiffIntegrity,
  buildRattleCertificate,
  parseRattleContracts,
  parseRattleOutput,
} from "./rattle-prover";

const SAMPLE_RATTLE = `#![targets("x86_64-linux")]

#[total]
pub fn fenced_write(lease_epoch: u64, writer_epoch: u64) -> bool
    requires { lease_epoch > 0 }
    ensures monotonic { result ≡ (writer_epoch ≥ lease_epoch) }
{
    writer_epoch >= lease_epoch
}
`;

describe("Rattle & AnTT formal prover domain", () => {
  test("extracts targets, #[total] functions, and requires/ensures clauses from .rt source", () => {
    const parsed = parseRattleContracts(SAMPLE_RATTLE, "fencing.rt");
    expect(parsed.targets).toEqual(["x86_64-linux"]);
    expect(parsed.totalFunctions).toEqual(["fenced_write"]);
    expect(parsed.clauses).toHaveLength(2);
    expect(parsed.clauses[0]?.kind).toBe("requires");
    expect(parsed.clauses[1]?.label).toBe("monotonic");
  });

  test("parses bazel/rattle .dev open goals and clean proved exit 0", () => {
    const ok = parseRattleOutput("Build completed successfully", "", 0);
    expect(ok.status).toBe("proved");

    const open = parseRattleOutput(
      "error: unsolved goals in fenced_write\n    goal loop_inv_1: writer_epoch >= lease_epoch\n    goal post_monotonic: result = true\n",
      "",
      1,
    );
    expect(open.status).toBe("open_goals");
    expect(open.openGoals).toHaveLength(2);
    expect(open.openGoals[0]?.goalName).toBe("loop_inv_1");
  });

  test("catches Rattle proof-cheating in diffs (proved=False, --unproved, axioms, weakened ensures)", () => {
    const cheatDiff = [
      "diff --git a/BUILD.bazel b/BUILD.bazel",
      "+rattle_library(name = 'x', proved = False)",
      "diff --git a/src/lib.rt b/src/lib.rt",
      "-    ensures monotonic { result ≡ true }",
      "+    requires { x < 10 }",
      "+    axioms = { trust_me }",
    ].join("\n");
    const findings = auditRattleDiffIntegrity(cheatDiff);
    const rules = findings.map((f) => f.rule);
    expect(rules).toContain("proved_false");
    expect(rules).toContain("ensures_removed");
    expect(rules).toContain("requires_added");
    expect(rules).toContain("axiom_escape");

    const parsed = parseRattleContracts(SAMPLE_RATTLE, "fencing.rt");
    const cert = buildRattleCertificate(
      parsed,
      { status: "cheating_detected", openGoals: [], errors: [], cheating: findings },
      "static-audit",
    );
    expect(cert.agentFeedback[0]).toContain("Proof-cheating detected");
  });
});
