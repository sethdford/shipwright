import { describe, expect, test } from "bun:test";
import { approveSpecDag, detectSpecDrift, planGoalDag } from "./ai-lead";

describe("AI Architect/Lead DAG & bidirectional spec-sync (Wave E3)", () => {
  const now = "2026-12-19T00:00:00.000Z";
  const repoFiles = [
    "src/contexts/delivery/domain/proof-receipt.ts",
    "src/contexts/delivery/domain/trust-policy.ts",
    "src/contexts/billing/domain/invoice.ts",
    "src/contexts/quality/domain/formal-prover.ts",
  ];

  test("grounds high-risk goal into executable spec DAG with HITL checkpoint", () => {
    const dag = planGoalDag("Add cryptographic billing sigstore attestation", repoFiles, now);
    expect(dag.nodes).toHaveLength(3);
    expect(dag.hitlCheckpoints).toEqual(["spec-contract"]);
    expect(dag.nodes[1]?.targetPaths).toContain("src/contexts/billing/domain/invoice.ts");
    expect(dag.specFingerprint).toMatch(/^spec-[0-9a-f]{8}-[0-9a-f]{8}$/);
  });

  test("blocks drift on unapproved HITL gate or out-of-scope file edits", () => {
    const dag = planGoalDag("Add billing invoice rounding guard", repoFiles, now);
    const unapproved = detectSpecDrift(dag, ["src/contexts/billing/domain/invoice.ts"]);
    expect(unapproved.inSync).toBe(false);
    expect(unapproved.findings.some((f) => f.kind === "unapproved_hitl_gate")).toBe(true);

    const approved = approveSpecDag(dag, "sethdford", now);
    const clean = detectSpecDrift(approved, ["src/contexts/billing/domain/invoice.ts"]);
    expect(clean.inSync).toBe(true);

    const drifted = detectSpecDrift(approved, [
      "src/contexts/billing/domain/invoice.ts",
      "scripts/sw-daemon.sh",
    ]);
    expect(drifted.inSync).toBe(false);
    expect(drifted.findings.some((f) => f.kind === "unapproved_path")).toBe(true);
  });
});
