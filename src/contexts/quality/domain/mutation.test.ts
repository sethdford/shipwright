import { describe, expect, test } from "bun:test";
import {
  applyMutantToContent,
  generateMutantsForFile,
  isMutableSourceFile,
  parseChangedLinesByFile,
  parseMutationArgs,
  renderMutationReport,
  summarizeMutationRun,
} from "./mutation";

describe("mutation domain", () => {
  test("parses CLI arguments cleanly", () => {
    expect(
      parseMutationArgs([
        "--base",
        "origin/main",
        "--max-mutants",
        "12",
        "--min-score",
        "80",
        "--json",
        "--",
        "bun",
        "test",
        "src/foo.test.ts",
      ]),
    ).toHaveProperty("value", {
      baseRef: "origin/main",
      files: [],
      testCmd: ["bun", "test", "src/foo.test.ts"],
      maxMutants: 12,
      minScorePct: 80,
      timeoutMs: 15_000,
      dryRun: false,
      json: true,
      help: false,
    });
  });

  test.each([
    [["--max-mutants"], '--max-mutants must be a whole number above 0, not ""'],
    [["--timeout-ms", "1e3"], '--timeout-ms must be a whole number above 0, not "1e3"'],
    [["--min-score", " "], '--min-score must be a number from 0 to 100, not " "'],
  ])("refuses the limit in %p", (args, error) => {
    expect(parseMutationArgs(args)).toEqual({ ok: false, error });
  });

  test("raises a test timeout below 500 ms to 500 ms", () => {
    expect(parseMutationArgs(["--timeout-ms", "100"])).toHaveProperty("value.timeoutMs", 500);
  });

  test.each([500, 1000, 60_000])("applies a given test timeout of %d ms as it is", (ms) => {
    const parsed = parseMutationArgs(["--timeout-ms", String(ms)]);
    expect(parsed).toHaveProperty("value.timeoutMs", ms);
  });

  test("filters non-source and test files from diffs and tracks added line numbers", () => {
    expect(isMutableSourceFile("src/pricing.ts")).toBe(true);
    expect(isMutableSourceFile("src/pricing.test.ts")).toBe(false);
    expect(isMutableSourceFile("README.md")).toBe(false);

    const diff = [
      "diff --git a/src/pricing.ts b/src/pricing.ts",
      "+++ b/src/pricing.ts",
      "@@ -1,2 +1,4 @@",
      " export function applyDiscount(price: number, pct: number): number {",
      "+  if (pct <= 0) return price;",
      "+  return price - (price * pct) / 100;",
      " }",
      "diff --git a/src/pricing.test.ts b/src/pricing.test.ts",
      "+++ b/src/pricing.test.ts",
      "@@ -1,1 +1,2 @@",
      "+expect(applyDiscount(100, 10)).toBe(90);",
    ].join("\n");

    const map = parseChangedLinesByFile(diff);
    expect(Array.from(map.keys())).toEqual(["src/pricing.ts"]);
    expect(Array.from(map.get("src/pricing.ts") ?? [])).toEqual([2, 3]);
  });

  test("generates surgical mutants only on changed lines and skips comments/strings", () => {
    const src = [
      'import { ok } from "./result";',
      "// if (a === b) return true;",
      'const msg = "a === b";',
      "export function applyDiscount(price: number, pct: number): number {",
      "  if (pct <= 0) return price;",
      "  return price - (price * pct) / 100;",
      "}",
    ].join("\n");

    const mutants = generateMutantsForFile("src/pricing.ts", src, new Set([1, 2, 3, 5, 6]), 10);
    expect(mutants.length).toBe(2);
    expect(mutants[0]?.line).toBe(5);
    expect(mutants[0]?.operator).toBe("relational");
    expect(mutants[0]?.mutatedLine).toContain("pct < 0");
    expect(mutants[1]?.line).toBe(6);
    expect(mutants[1]?.operator).toBe("arithmetic");
    expect(mutants[1]?.mutatedLine).toContain("price + (price * pct)");

    const first = mutants[0];
    expect(first).toBeDefined();
    if (!first) return;
    const mutated = applyMutantToContent(src, first);
    expect(mutated).toContain("if (pct < 0) return price;");
    expect(mutated).not.toContain("if (pct <= 0) return price;");
  });

  test("computes mutation score, verdict, and renders survivors", () => {
    const m1 = {
      id: "M1",
      file: "src/pricing.ts",
      line: 5,
      operator: "relational" as const,
      originalLine: "  if (pct <= 0) return price;",
      mutatedLine: "  if (pct < 0) return price;",
      description: "tighten <= to <",
    };
    const m2 = { ...m1, id: "M2", line: 6, description: "flip - to +" };
    const report = summarizeMutationRun(
      [
        { mutant: m1, status: "killed", durationMs: 42 },
        { mutant: m2, status: "survived", durationMs: 38 },
      ],
      {
        generatedAt: "2026-12-18T12:00:00Z",
        baseRef: "HEAD",
        testCommand: ["bun", "test"],
        minScorePct: 70,
      },
    );
    expect(report.scorePct).toBe(50);
    expect(report.verdict).toBe("fail");
    expect(report.survivors).toHaveLength(1);
    const rendered = renderMutationReport(report);
    expect(rendered).toContain("50% kill score");
    expect(rendered).toContain("SURVIVING MUTANTS");
    expect(rendered).toContain("src/pricing.ts:6");
  });

  test("a plain check and a returned text get mutants too, but never inside a string", () => {
    const src = [
      "export function fmt(dir: string): string {",
      '  if (existsSync(join(dir, "Cargo.toml"))) return "cargo fmt";',
      "  } else if (ready) {",
      "  while (more()) step();",
      '  return "gofmt -w .";',
      '  return "";',
      '  const note = "if (x) return \\"y\\"";',
      "}",
    ].join("\n");
    const mutants = generateMutantsForFile("src/fmt.ts", src, new Set([2, 3, 4, 5, 6, 7]), 10);
    expect(mutants.map((m) => [m.line, m.operator, m.mutatedLine.trim()])).toEqual([
      [2, "condition", 'if (!existsSync(join(dir, "Cargo.toml"))) return "cargo fmt";'],
      [3, "condition", "} else if (!ready) {"],
      [4, "condition", "while (!more()) step();"],
      [5, "string", 'return "";'],
    ]);
  });

  test("an operator in the code still wins over negating the condition", () => {
    const mutants = generateMutantsForFile("src/a.ts", "  if (a === b) return x;", null, 5);
    expect(mutants[0]?.operator).toBe("equality");
  });
});
