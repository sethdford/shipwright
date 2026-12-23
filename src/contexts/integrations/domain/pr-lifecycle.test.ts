import { describe, expect, test } from "bun:test";
import { openedByShipwright } from "./pr-activity";
import {
  analyzePrDiff,
  buildReviewCommentBody,
  computePrRiskTier,
  countStaleApprovals,
  evaluateHeadChecks,
  extractOriginatingIssue,
  formatPrAge,
  parsePrArgs,
  renderPrStatusTable,
} from "./pr-lifecycle";

describe("pr-lifecycle domain", () => {
  test("parsePrArgs parses all subcommands and errors", () => {
    expect(parsePrArgs([])).toEqual({ kind: "help" });
    expect(parsePrArgs(["--help"])).toEqual({ kind: "help" });
    expect(parsePrArgs(["review", "42"])).toEqual({ kind: "review", prNumber: "42" });
    expect(parsePrArgs(["merge", "42"])).toEqual({ kind: "merge", prNumber: "42" });
    expect(parsePrArgs(["cleanup"])).toEqual({ kind: "cleanup" });
    expect(parsePrArgs(["status"])).toEqual({ kind: "status" });
    expect(parsePrArgs(["patrol"])).toEqual({ kind: "patrol" });
    expect(parsePrArgs(["bogus"])).toEqual({ kind: "unknown", subcommand: "bogus" });
  });

  test("analyzePrDiff counts files/lines and flags HACK/TODO and console.log", () => {
    const clean = analyzePrDiff("diff --git a/a.ts b/a.ts\n+const x = 1;\n-const x = 0;\n");
    expect(clean.fileCount).toBe(1);
    expect(clean.lineAdditions).toBe(1);
    expect(clean.lineDeletions).toBe(1);
    expect(clean.warnings).toHaveLength(0);
    expect(buildReviewCommentBody(clean)).toContain("No concerning patterns detected");

    const dirty = analyzePrDiff("diff --git a/a.ts b/a.ts\n+// TODO fix\n+console.log('hi');\n");
    expect(dirty.warnings).toHaveLength(2);
    expect(buildReviewCommentBody(dirty)).toContain("Issues found:** 2");
  });

  test("extractOriginatingIssue finds closes/fixes/resolves references", () => {
    expect(extractOriginatingIssue("Summary\nCloses #42\n")).toBe("42");
    expect(extractOriginatingIssue("fixes #99")).toBe("99");
    expect(extractOriginatingIssue("no issue here")).toBeNull();
  });

  test("evaluateHeadChecks and countStaleApprovals enforce current-head SHA discipline", () => {
    expect(evaluateHeadChecks([{ status: "completed", conclusion: "success" }])).toEqual({
      ok: true,
      failed: 0,
      pending: 0,
      total: 1,
    });
    expect(evaluateHeadChecks([{ status: "completed", conclusion: "failure" }]).ok).toBe(false);
    expect(evaluateHeadChecks([{ status: "in_progress", conclusion: null }]).ok).toBe(false);

    expect(
      countStaleApprovals(
        [
          { state: "APPROVED", submittedAt: "2026-01-01T00:00:00Z" },
          { state: "APPROVED", submittedAt: "2026-01-03T00:00:00Z" },
        ],
        "2026-01-02T00:00:00Z",
      ),
    ).toBe(1);
  });

  test("computePrRiskTier matches policy glob patterns in severity order", () => {
    const rules = {
      critical: ["src/auth/**"],
      high: ["scripts/*.sh"],
      medium: ["docs/**"],
    };
    expect(computePrRiskTier(["src/auth/token.ts"], rules)).toBe("critical");
    expect(computePrRiskTier(["scripts/sw.sh"], rules)).toBe("high");
    expect(computePrRiskTier(["docs/readme.md"], rules)).toBe("medium");
    expect(computePrRiskTier(["README.md"], rules)).toBe("low");
    expect(computePrRiskTier([], rules)).toBe("low");
    expect(computePrRiskTier(["a.ts"], null)).toBe("medium");
  });

  test("openedByShipwright, formatPrAge, and renderPrStatusTable", () => {
    const mark = "<!-- shipwright-idempotency-key: pipeline:r1:pr:feat/x -->";
    expect(openedByShipwright({ body: `Closes #42\n\n${mark}` })).toBe(true);
    expect(openedByShipwright({ body: "Fixes an issue in the pipeline" })).toBe(false);
    expect(formatPrAge("2026-01-01T00:00:00Z", Date.parse("2026-01-03T00:00:00Z"))).toBe("2d");
    expect(renderPrStatusTable([], Date.now())).toBe("No open pull requests");
  });
});
