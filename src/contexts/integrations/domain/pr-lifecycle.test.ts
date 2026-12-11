import { describe, expect, test } from "bun:test";
import {
  analyzePrDiff,
  buildReviewComment,
  computeRiskTier,
  countStaleApprovals,
  evaluateCheckRunsForHead,
  extractOriginatingIssue,
  formatPrAge,
  hasFailingRollup,
  isShipwrightPrTitle,
  parsePrArgs,
  renderPrHelp,
  renderPrStatus,
} from "./pr-lifecycle";

describe("pr-lifecycle domain", () => {
  test("parses subcommands and PR numbers", () => {
    expect(parsePrArgs([])).toMatchObject({ subcommand: "help" });
    expect(parsePrArgs(["--help"])).toMatchObject({ subcommand: "help" });
    expect(parsePrArgs(["review", "42"])).toMatchObject({ subcommand: "review", prNumber: 42 });
    expect(parsePrArgs(["merge"]).subcommand).toBe("merge");
    expect(parsePrArgs(["merge"]).prNumber).toBeUndefined();
    expect(parsePrArgs(["nonexistent"])).toMatchObject({ subcommand: "unknown" });
  });

  test("analyzes PR diffs for markers, console statements, and size", () => {
    const clean = analyzePrDiff("diff --git a/a.ts b/a.ts\n+const x = 1;\n-const y = 2;\n");
    expect(clean.fileCount).toBe(1);
    expect(clean.issuesFound).toBe(0);
    expect(buildReviewComment(clean)).toContain("No concerning patterns detected");

    const dirty = analyzePrDiff("diff --git a/a.ts b/a.ts\n+// TODO fix\n+console.log('hi');\n");
    expect(dirty.issuesFound).toBe(2);
    expect(buildReviewComment(dirty)).toContain("HACK/TODO/FIXME");
    expect(buildReviewComment(dirty)).toContain("console.log");
  });

  test("extracts originating issue and computes risk tier", () => {
    expect(extractOriginatingIssue("Summary\nCloses #123\n")).toBe(123);
    expect(extractOriginatingIssue("no refs")).toBeNull();
    expect(
      computeRiskTier(["src/auth/login.ts"], { critical: ["src/auth/**"], high: ["src/**"] }),
    ).toBe("critical");
    expect(computeRiskTier(["README.md"], { critical: ["src/**"] })).toBe("low");
    expect(computeRiskTier(["a.ts"], null)).toBe("medium");
  });

  test("evaluates check runs, stale approvals, rollup, and titles", () => {
    expect(evaluateCheckRunsForHead([]).verdict).toBe("no_checks");
    expect(evaluateCheckRunsForHead([{ status: "completed", conclusion: "success" }]).verdict).toBe(
      "ok",
    );
    expect(evaluateCheckRunsForHead([{ status: "completed", conclusion: "failure" }]).verdict).toBe(
      "failed",
    );
    expect(evaluateCheckRunsForHead([{ status: "in_progress", conclusion: null }]).verdict).toBe(
      "pending",
    );
    expect(
      countStaleApprovals(
        [{ state: "APPROVED", submittedAt: "2026-01-01T00:00:00Z" }],
        "2026-01-02T00:00:00Z",
      ),
    ).toBe(1);
    expect(hasFailingRollup([])).toBe(true);
    expect(hasFailingRollup([{ state: "SUCCESS" }])).toBe(false);
    expect(hasFailingRollup([{ state: "FAILURE" }])).toBe(true);
    expect(isShipwrightPrTitle("Pipeline: fix auth")).toBe(true);
    expect(isShipwrightPrTitle("Random docs update")).toBe(false);
  });

  test("formats PR age, status table, and help", () => {
    const now = Date.parse("2026-01-05T00:00:00Z");
    expect(formatPrAge("2026-01-04T20:00:00Z", now)).toBe("4h");
    expect(formatPrAge("2026-01-01T00:00:00Z", now)).toBe("4d");
    expect(renderPrStatus([], now)).toContain("No open pull requests");
    expect(
      renderPrStatus(
        [
          {
            number: 42,
            title: "Test PR",
            state: "OPEN",
            createdAt: "2026-01-04T20:00:00Z",
            reviewDecision: "APPROVED",
            statusCheckRollup: [{ state: "success" }],
          },
        ],
        now,
      ),
    ).toContain("#42");
    expect(renderPrHelp()).toContain("patrol");
  });
});
