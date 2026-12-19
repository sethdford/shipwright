import { describe, expect, test } from "bun:test";
import { evaluateScopedBlastRadius } from "./scope-blast-radius";

describe("evaluateScopedBlastRadius (#8993)", () => {
  test("rejects docs-only task that touches src/ or .github/workflows/", () => {
    const diff = [
      "diff --git a/docs/guide.md b/docs/guide.md",
      "+++ b/docs/guide.md",
      "+Updated guide",
      "diff --git a/src/main.ts b/src/main.ts",
      "+++ b/src/main.ts",
      "+console.log('sneaky');",
      "diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml",
      "+++ b/.github/workflows/ci.yml",
      "+run: echo hi",
    ].join("\n");
    const res = evaluateScopedBlastRadius(diff, {
      allowedPathGlobs: ["docs/**", "README.md"],
      maxFiles: 5,
      maxChangedLines: 100,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.some((v) => v.kind === "out_of_scope_path")).toBe(true);
      expect(res.error.some((v) => v.kind === "protected_path")).toBe(true);
    }
  });

  test("accepts within-scope patch and enforces file/line budget boundaries", () => {
    const goodDiff = [
      "diff --git a/docs/guide.md b/docs/guide.md",
      "+++ b/docs/guide.md",
      "+Line 1",
      "+Line 2",
    ].join("\n");
    const okRes = evaluateScopedBlastRadius(goodDiff, {
      allowedPathGlobs: ["docs/**"],
      maxFiles: 1,
      maxChangedLines: 2,
    });
    expect(okRes.ok).toBe(true);

    const overLine = evaluateScopedBlastRadius(goodDiff, {
      allowedPathGlobs: ["docs/**"],
      maxFiles: 1,
      maxChangedLines: 1,
    });
    expect(overLine.ok).toBe(false);
    if (!overLine.ok) expect(overLine.error[0]?.kind).toBe("line_budget_exceeded");
  });
});
