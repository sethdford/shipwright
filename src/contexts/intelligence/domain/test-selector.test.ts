import { describe, expect, test } from "bun:test";
import { type ImportEdge, selectAffectedTests } from "./test-selector";

const ALL_FILES = [
  "src/auth/token.ts",
  "src/auth/token.test.ts",
  "src/api/middleware.ts",
  "src/api/middleware.test.ts",
  "src/billing/invoice.ts",
  "src/billing/invoice.test.ts",
  "src/ui/card.ts",
  "src/ui/card.test.ts",
  "src/ui/table.test.ts",
  "src/cli/help.test.ts",
  "src/cli/version.test.ts",
];

const EDGES: ImportEdge[] = [
  { from: "src/api/middleware.ts", to: "src/auth/token.ts" },
  { from: "src/api/middleware.test.ts", to: "src/api/middleware.ts" },
  { from: "src/billing/invoice.test.ts", to: "src/billing/invoice.ts" },
];

describe("selectAffectedTests", () => {
  test("selects direct sibling tests and transitively importing tests with high savings", () => {
    const res = selectAffectedTests(["src/auth/token.ts"], EDGES, ALL_FILES);
    expect(res.fallbackToFullSuite).toBe(false);
    expect(res.directTests).toEqual(["src/auth/token.test.ts"]);
    expect(res.transitiveTests).toEqual(["src/api/middleware.test.ts"]);
    expect(res.selectedTests).toEqual(["src/api/middleware.test.ts", "src/auth/token.test.ts"]);
    expect(res.estimatedTimeSavingsPct).toBeGreaterThanOrEqual(70);
  });

  test("fails closed to full suite on global triggers or excessive blast radius", () => {
    const lock = selectAffectedTests(["package.json"], EDGES, ALL_FILES);
    expect(lock.fallbackToFullSuite).toBe(true);
    expect(lock.selectedTests.length).toBe(7);

    const kernel = selectAffectedTests(["src/shared/kernel/durability.ts"], EDGES, ALL_FILES);
    expect(kernel.fallbackToFullSuite).toBe(true);

    const wide = selectAffectedTests(["src/auth/token.ts"], EDGES, ALL_FILES, {
      maxBlastRatio: 0.1,
    });
    expect(wide.fallbackToFullSuite).toBe(true);
    expect(wide.reason).toContain("blast radius");
  });
});
