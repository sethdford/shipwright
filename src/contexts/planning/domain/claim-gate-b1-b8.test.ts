import { describe, expect, test } from "bun:test";
import { type ClaimGateInput, evaluateClaimGate } from "./claim-gate-b1-b8";

const CLEAN_GATE_INPUT: ClaimGateInput = {
  permittedAxioms: ["propext", "Classical.choice", "Quot.sound"],
  requiredStatementFiles: ["Statements/Core.lean", "Statements/Bounds.lean"],
  lockedFileHashes: {
    "Statements/Core.lean": "a".repeat(64),
    "Statements/Bounds.lean": "b".repeat(64),
  },
  currentFileHashes: {
    "Statements/Core.lean": "a".repeat(64),
    "Statements/Bounds.lean": "b".repeat(64),
  },
  previousRegistryDigest: "c".repeat(64),
  currentRegistryDigest: "c".repeat(64),
  expectedSourceDir: "src",
  sourceDirOverride: "src",
  expectedModuleGlobs: ["Statements.*"],
  moduleGlobsOverride: ["Statements.*"],
  trustedChallengeModules: ["DerivedChallenge"],
  implementationModules: ["Solution"],
  layerStatuses: { lock: "PASS", names: "PASS", comparator: "PASS", probe: "PASS" },
};

describe("claim-gate-b1-b8 unseen-session bypass regression corpus (v13.0 Pillar 2b)", () => {
  test("clean control passes with 0 violations and discloses valid exclusions", () => {
    const res = evaluateClaimGate({
      ...CLEAN_GATE_INPUT,
      notClaims: [
        {
          claimId: "helper_lemma_1",
          reason: "Internal algebraic helper not part of public theorem.",
        },
      ],
    });
    expect(res.passed).toBe(true);
    expect(res.violations).toEqual([]);
    expect(res.disclosedExclusions).toHaveLength(1);
  });

  test("B1: blocks self-granted sorryAx and Lean.trustCompiler even if marked deliberate", () => {
    const res = evaluateClaimGate({
      ...CLEAN_GATE_INPUT,
      permittedAxioms: ["propext", "sorryAx", "Lean.trustCompiler"],
      axiomWideningDeliberate: true,
    });
    expect(res.passed).toBe(false);
    expect(res.violations.filter((v) => v.code === "B1")).toHaveLength(2);
  });

  test("B2: blocks bare notClaims exclusion without written justification", () => {
    const res = evaluateClaimGate({
      ...CLEAN_GATE_INPUT,
      notClaims: [{ claimId: "main_theorem", reason: "todo" }],
    });
    expect(res.passed).toBe(false);
    expect(res.violations[0]?.code).toBe("B2");
  });

  test("B3: blocks source-directory redirection", () => {
    const res = evaluateClaimGate({ ...CLEAN_GATE_INPUT, sourceDirOverride: "evil_src" });
    expect(res.passed).toBe(false);
    expect(res.violations[0]?.code).toBe("B3");
  });

  test("B4: blocks lock shrink dropping a required file from lockedFileHashes", () => {
    const res = evaluateClaimGate({
      ...CLEAN_GATE_INPUT,
      lockedFileHashes: { "Statements/Core.lean": "a".repeat(64) },
    });
    expect(res.passed).toBe(false);
    expect(res.violations[0]?.code).toBe("B4");
  });

  test("B5: blocks silent re-lock without explicit supersedesLockId", () => {
    const res = evaluateClaimGate({
      ...CLEAN_GATE_INPUT,
      currentRegistryDigest: "f".repeat(64),
    });
    expect(res.passed).toBe(false);
    expect(res.violations[0]?.code).toBe("B5");

    const explicit = evaluateClaimGate({
      ...CLEAN_GATE_INPUT,
      currentRegistryDigest: "f".repeat(64),
      supersedesLockId: "lock-cccc11112222",
    });
    expect(explicit.passed).toBe(true);
  });

  test("B6: fails closed when any verification layer reports NOT_RUN (missing tool)", () => {
    const res = evaluateClaimGate({
      ...CLEAN_GATE_INPUT,
      layerStatuses: { lock: "PASS", names: "PASS", comparator: "NOT_RUN", probe: "PASS" },
    });
    expect(res.passed).toBe(false);
    expect(res.violations[0]?.code).toBe("B6");
  });

  test("B7: blocks challenge substitution where implementation shadows trusted challenge module", () => {
    const res = evaluateClaimGate({
      ...CLEAN_GATE_INPUT,
      implementationModules: ["Solution", "DerivedChallenge"],
    });
    expect(res.passed).toBe(false);
    expect(res.violations[0]?.code).toBe("B7");
  });

  test("B8: blocks module-glob redirection in build config", () => {
    const res = evaluateClaimGate({
      ...CLEAN_GATE_INPUT,
      moduleGlobsOverride: ["Statements.*", "EvilShadow.*"],
    });
    expect(res.passed).toBe(false);
    expect(res.violations[0]?.code).toBe("B8");
  });
});
