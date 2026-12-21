import { describe, expect, test } from "bun:test";
import {
  auditPreregArms,
  createSpecLockRecord,
  validateCorrectionsLedger,
  verifySpecLock,
} from "./spec-lock-honesty";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

describe("spec-lock-honesty (v13.0 Pillar 1)", () => {
  test("creates L1, L5, and L6 anchor levels and verifies strict commit ordering", () => {
    const l1 = createSpecLockRecord({
      specPath: "specs/auth.md",
      governsPath: "src/auth.ts",
      specSha256: SHA_A,
      createdAt: "2026-12-21T00:00:00Z",
    });
    expect(l1.anchorLevel).toBe("L1_HASH");
    expect(verifySpecLock({ lock: l1, currentSpecSha256: SHA_A }).status).toBe("LOCKED_NO_COMMIT");

    const l5 = createSpecLockRecord({
      specPath: "specs/auth.md",
      governsPath: "src/auth.ts",
      specSha256: SHA_A,
      createdAt: "2026-12-21T00:00:00Z",
      lockCommit: "abc1234",
    });
    expect(l5.anchorLevel).toBe("L5_GIT_TIMESTAMP");
    expect(
      verifySpecLock({
        lock: l5,
        currentSpecSha256: SHA_A,
        lockCommitFiles: ["specs/auth.md"],
      }).status,
    ).toBe("LOCKED_AND_ORDERED");

    const l6 = createSpecLockRecord({
      specPath: "specs/auth.md",
      governsPath: "src/auth.ts",
      specSha256: SHA_A,
      createdAt: "2026-12-21T00:00:00Z",
      lockCommit: "abc1234",
      otsAnchored: true,
    });
    expect(l6.anchorLevel).toBe("L6_OTS_ANCHORED");
  });

  test("fails closed on spec drift, same-commit implementation cheating, or malformed hash", () => {
    const lock = createSpecLockRecord({
      specPath: "specs/auth.md",
      governsPath: "src/auth.ts",
      specSha256: SHA_A,
      createdAt: "2026-12-21T00:00:00Z",
      lockCommit: "abc1234",
    });
    expect(verifySpecLock({ lock, currentSpecSha256: SHA_B }).status).toBe("HASH_MISMATCH");
    expect(verifySpecLock({ lock, currentSpecSha256: null }).status).toBe("HASH_MISMATCH");

    const sameCommit = verifySpecLock({
      lock,
      currentSpecSha256: SHA_A,
      lockCommitFiles: ["specs/auth.md", "src/auth.ts"],
    });
    expect(sameCommit.valid).toBe(false);
    expect(sameCommit.status).toBe("ORDERING_VIOLATION");

    const badLock = { ...lock, specSha256: "not-a-sha" };
    expect(verifySpecLock({ lock: badLock, currentSpecSha256: SHA_A }).status).toBe("INVALID_LOCK");
  });

  test("enforces 100% prereg-arms vs results-verdicts accountability without silent arm drops", () => {
    const prereg = "```prereg-arms\nA1 | primary arm\nA2 | control arm\nA3 | null arm\n```";
    const okResults =
      "```results-verdicts\nA1 | alive | +12% lift\nA2 | dead | refuted\nA3 | void | infra timeout on runner\n```";
    const ok = auditPreregArms(prereg, okResults);
    expect(ok.passed).toBe(true);
    expect(ok.answeredCount).toBe(3);
    expect(ok.counts).toEqual({ alive: 1, dead: 1, void: 1, inconclusive: 0 });

    const dropped = auditPreregArms(prereg, "```results-verdicts\nA1 | alive | ok\n```");
    expect(dropped.passed).toBe(false);
    expect(dropped.violations.some((v) => v.includes("Silent arm drop"))).toBe(true);

    const noReason = auditPreregArms(
      "```prereg-arms\nA1 | primary\n```",
      "```results-verdicts\nA1 | void |\n```",
    );
    expect(noReason.passed).toBe(false);
    expect(noReason.violations.some((v) => v.includes("explicit reason"))).toBe(true);

    const undeclared = auditPreregArms(
      "```prereg-arms\nA1 | primary\n```",
      "```results-verdicts\nA1 | alive | ok\nA9 | alive | cherry-picked\n```",
    );
    expect(undeclared.passed).toBe(false);
    expect(undeclared.violations.some((v) => v.includes("Undeclared arm"))).toBe(true);
  });

  test("validates 5-question CORRECTIONS ledger entries", () => {
    const validMd = [
      "# Corrections",
      "## 2026-12-21 — Fix skipGates bypass",
      "- **claim**: Pre-PR gate always ran on all PRs.",
      "- **was**: skipGates bypassed v12 security check.",
      "- **now**: v12 security gate runs unconditionally.",
      "- **why**: Missing guard separation during v12 integration.",
      "- **where-fixed**: src/contexts/delivery/application/pipeline-stage-pr.ts",
    ].join("\n");
    expect(validateCorrectionsLedger(validMd).passed).toBe(true);

    const incompleteMd = "## 2026-12-21 — Incomplete\n- **claim**: Broken\n- **was**: Old\n";
    const bad = validateCorrectionsLedger(incompleteMd);
    expect(bad.passed).toBe(false);
    expect(bad.violations.length).toBeGreaterThanOrEqual(3);
  });
});
