import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FsMutationPort } from "../../adapters/quality/fs-mutation-port";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { mutateCommand } from "./mutate";

let env: TestEnv | undefined;

afterEach(async () => {
  await env?.cleanup();
  env = undefined;
});

describe("mutate CLI command (real end-to-end mutant kill & survivor detection)", () => {
  test("passes when real tests kill mutants and fails when coverage-theater tests miss them", async () => {
    env = await createTestEnv();
    const dir = join(env.root, "repo");
    mkdirSync(dir, { recursive: true });
    const srcPath = join(dir, "pricing.ts");
    const strongTestPath = join(dir, "strong.test.ts");
    const weakTestPath = join(dir, "weak.test.ts");

    const originalSrc = [
      "export function applyDiscount(price: number, pct: number): number {",
      "  if (pct <= 0) return price;",
      "  return price - (price * pct) / 100;",
      "}",
      "",
    ].join("\n");
    writeFileSync(srcPath, originalSrc, "utf8");
    writeFileSync(
      strongTestPath,
      [
        'import { expect, test } from "bun:test";',
        'import { applyDiscount } from "./pricing";',
        'test("discounts accurately and handles zero", () => {',
        "  expect(applyDiscount(100, 0)).toBe(100);",
        "  expect(applyDiscount(100, 10)).toBe(90);",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      weakTestPath,
      [
        'import { expect, test } from "bun:test";',
        'import { applyDiscount } from "./pricing";',
        'test("coverage theater: only checks type, never value", () => {',
        '  expect(typeof applyDiscount(100, 10)).toBe("number");',
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    const port = new FsMutationPort(() => dir);
    const bunBin = process.execPath;

    // 1. Weak "coverage theater" test: 100% line execution, 0% mutant kills -> FAIL
    const weakIo = captureIO();
    const weakRc = await mutateCommand.run(
      ["--file", srcPath, "--min-score", "80", "--json", "--", bunBin, "test", weakTestPath],
      commandContext(weakIo, undefined, {}, undefined, { mutation: port }),
    );
    expect(weakRc).toBe(1);
    const weakReport = JSON.parse(weakIo.outLines.join("")) as {
      verdict: string;
      scorePct: number;
      survived: number;
    };
    expect(weakReport.verdict).toBe("fail");
    expect(weakReport.survived).toBeGreaterThan(0);
    // Original source file MUST be restored verbatim
    expect(readFileSync(srcPath, "utf8")).toBe(originalSrc);

    // 2. Strong assertion test: kills all mutants -> PASS
    const strongIo = captureIO();
    const strongRc = await mutateCommand.run(
      ["--file", srcPath, "--min-score", "50", "--json", "--", bunBin, "test", strongTestPath],
      commandContext(strongIo, undefined, {}, undefined, { mutation: port }),
    );
    expect(strongRc).toBe(0);
    const strongReport = JSON.parse(strongIo.outLines.join("")) as {
      verdict: string;
      killed: number;
    };
    expect(strongReport.verdict).toBe("pass");
    expect(strongReport.killed).toBeGreaterThan(0);
    expect(readFileSync(srcPath, "utf8")).toBe(originalSrc);
  });
});
