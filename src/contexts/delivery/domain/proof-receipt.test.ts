import { describe, expect, test } from "bun:test";
import {
  auditDiffIntegrity,
  type ProofReceipt,
  parseReviewVerdict,
  renderPrBodyWithProof,
} from "./proof-receipt";
import { planTeam } from "./team-planner";

describe("auditDiffIntegrity", () => {
  test("passes a clean diff with real implementation and tests", () => {
    const diff = [
      "diff --git a/src/math.ts b/src/math.ts",
      "+++ b/src/math.ts",
      "+export const add = (a: number, b: number) => a + b;",
      "diff --git a/src/math.test.ts b/src/math.test.ts",
      "+++ b/src/math.test.ts",
      "+expect(add(2, 3)).toBe(5);",
    ].join("\n");
    const res = auditDiffIntegrity(diff);
    expect(res.passed).toBe(true);
    expect(res.blocking).toEqual([]);
    expect(res.filesChanged).toEqual(["src/math.ts", "src/math.test.ts"]);
  });

  test("blocks Google AutoRepair-style test cheating (.skip, @Ignore, empty catch)", () => {
    const diff = [
      "diff --git a/src/auth.test.ts b/src/auth.test.ts",
      "+++ b/src/auth.test.ts",
      '+test.skip("broken auth", () => {});',
      "+try { fail(); } catch (e) {}",
    ].join("\n");
    const res = auditDiffIntegrity(diff);
    expect(res.passed).toBe(false);
    expect(res.blocking.some((b) => b.includes("skipped test added"))).toBe(true);
    expect(res.blocking.some((b) => b.includes("empty catch"))).toBe(true);
  });

  test("blocks leaked tokens/private keys and protected trust-boundary files", () => {
    const diff = [
      "diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml",
      "+++ b/.github/workflows/ci.yml",
      "+run: echo hello",
      "diff --git a/src/leak.ts b/src/leak.ts",
      "+++ b/src/leak.ts",
      "+const key = '-----BEGIN PRIVATE KEY-----';",
    ].join("\n");
    const res = auditDiffIntegrity(diff);
    expect(res.passed).toBe(false);
    expect(res.blocking.some((b) => b.includes("protected trust-boundary"))).toBe(true);
    expect(res.blocking.some((b) => b.includes("private key"))).toBe(true);
  });
});

describe("parseReviewVerdict", () => {
  test("approves explicit VERDICT: APPROVE without blocking tags", () => {
    const v = parseReviewVerdict("# Review\n\nVERDICT: APPROVE\nLooks clean and well-tested.");
    expect(v.approved).toBe(true);
    expect(v.blockingFindings).toEqual([]);
  });

  test("rejects VERDICT: REQUEST_CHANGES and extracts blocking findings", () => {
    const v = parseReviewVerdict(
      "# Review\n\n- [Blocking] Missing input validation on user ID\nVERDICT: REQUEST_CHANGES",
    );
    expect(v.approved).toBe(false);
    expect(v.blockingFindings).toHaveLength(1);
    expect(v.blockingFindings[0]).toContain("Missing input validation");
  });

  test("rejects [Critical] finding even without explicit REQUEST_CHANGES line", () => {
    const v = parseReviewVerdict("Found a bug:\n- [Critical] SQL injection in query builder");
    expect(v.approved).toBe(false);
    expect(v.blockingFindings).toHaveLength(1);
  });

  test("treats legacy prose review without blocking markers as approved", () => {
    const v = parseReviewVerdict("# Code Review\nNo blocking issues found.");
    expect(v.approved).toBe(true);
  });
});

describe("renderPrBodyWithProof", () => {
  test("includes Closes #N, Team Plan, Proof Receipt table, and Run-the-App Proof", () => {
    const team = planTeam({ tier: "m", complexity: 5, labels: ["feature"], requestedAgents: 1 });
    const receipt: ProofReceipt = {
      schema: 1,
      runId: "pipeline-42",
      issueNumber: "42",
      branch: "feat/issue-42-auth",
      baseBranch: "main",
      commitSha: "abcdef1234567890",
      generatedAt: "2026-12-16T00:00:00.000Z",
      sizing: {
        tier: team.tier,
        topology: team.topology,
        roles: team.roles.map((r) => r.role),
        attempts: team.attempts,
      },
      verification: {
        testCommand: "bun test",
        testsPassed: true,
        diffAuditPassed: true,
        diffBlocking: [],
        reviewApproved: true,
        appProofStatus: "pass",
      },
      formalProof: {
        solver: "z3",
        proved: 3,
        counterexamples: 0,
        verdict: "proved",
      },
      transcriptMerkle: {
        root: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        leafCount: 5,
        modelFamilies: ["anthropic", "openai"],
      },
    };
    const md = renderPrBodyWithProof({
      goal: "Add JWT auth",
      issueNumber: "42",
      planSummary: "- [x] Add JWT middleware",
      teamPlan: team,
      receipt,
      reviewSummary: "All checks verified.",
      appProofSection: "### Browser check\n- Login flow verified",
    });
    expect(md).toContain("Closes #42");
    expect(md).toContain("## Scope & Team Plan");
    expect(md).toContain("## Verification & Proof Receipt");
    expect(md).toContain("`abcdef1234567890`");
    expect(md).toContain("Formal Verification (z3)");
    expect(md).toContain("Transcript Merkle Root");
    expect(md).toContain("Login flow verified");
  });
});

describe("parseReviewVerdict explicit flag", () => {
  test("marks explicit verdicts and leaves prose or empty reviews non-explicit", () => {
    expect(parseReviewVerdict("VERDICT: APPROVE").explicit).toBe(true);
    expect(parseReviewVerdict("VERDICT: REQUEST_CHANGES").explicit).toBe(true);
    expect(parseReviewVerdict("# Code Review\nNo blocking issues found.").explicit).toBe(false);
    expect(parseReviewVerdict("").explicit).toBe(false);
  });
});
