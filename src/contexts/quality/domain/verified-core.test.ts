import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { emitLeanCore, LEAN_CORE_PATH, SMT_CORE_PATH, VERIFIED_CORE_PATH } from "./core-emit";
import { coreMutants } from "./core-mutants";
import { parseVerifiedCore } from "./core-parser";

const ROOT = resolve(import.meta.dir, "../../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const fn = (body: string, returns = "boolean") =>
  `export function f(a: number, b: boolean): ${returns} { ${body} }`;

describe("verified core translation (ADR-0046)", () => {
  test("translates operators, precedence and conditionals", () => {
    const lean = emitLeanCore(fn("return a === 1 || (b && a + 2 <= 3);"));
    expect(lean).toContain("((a == 1) || (b && (decide ((a + 2) <= 3))))");
    expect(emitLeanCore(fn("return b ? a - 1 : 0;", "number"))).toContain(
      "(if b then (a - 1) else 0)",
    );
  });

  test.each([
    ["a statement before the return", fn("const x = 1; return b;")],
    ["a method call", fn("return a.toString() === 1;")],
    ["a string", fn('return "x" === "y";')],
    ["division", fn("return a / 2;", "number")],
    ["loose equality", fn("return a == 1;")],
    ["a number used as a boolean", fn("return a && b;")],
    ["the wrong result type", fn("return a;")],
    ["an unknown name", fn("return c;")],
    ["a call to a later function", fn("return g(a);")],
    ["a chained comparison", fn("return 1 < a < 3;")],
    ["code outside a function", `const secret = 1;\n${fn("return b;")}`],
    ["an unexported function", fn("return b;").replace("export ", "")],
    ["an empty file", "// nothing here"],
  ])("refuses %s", (_name, source) => {
    expect(() => parseVerifiedCore(source)).toThrow("verified core");
  });

  test("mutants change the function they name and keep the others", () => {
    const functions = parseVerifiedCore(fn("return b && a < 3;"));
    const labels = coreMutants(functions).map((m) => m.label);
    expect(labels).toContain("f := (b || (decide (a < 3)))");
    expect(labels).toContain("f := (b && (decide (a <= 3)))");
    expect(labels).toContain("f := b");
    expect(new Set(labels).size).toBe(labels.length);
  });

  test("every function of the core has a theorem and is called by production code", () => {
    const theorems = read("lean/ShipwrightKernel/CoreTheorems.lean");
    const callers = [
      "src/adapters/durability/sqlite/queue.ts",
      "src/adapters/durability/postgres/queue.ts",
      "src/contexts/orchestration/domain/budget.ts",
      "src/contexts/quality/domain/pcc-kernel.ts",
      "src/contexts/delivery/domain/proof-attestation.ts",
      "src/contexts/governance/domain/reference-monitor.ts",
      "src/contexts/governance/domain/purpose-ifc.ts",
      "src/contexts/orchestration/domain/flow.ts",
      "src/contexts/orchestration/application/daemon-reaper.ts",
      "src/contexts/delivery/domain/pipeline-machine.ts",
      "src/adapters/delivery/patch-judge.ts",
    ].map(read);
    for (const { name } of parseVerifiedCore(read(VERIFIED_CORE_PATH))) {
      expect(theorems).toMatch(new RegExp(`\\b${name}\\b`));
      expect(callers.some((text) => text.includes(`${name}(`))).toBe(true);
      expect(read(LEAN_CORE_PATH)).toContain(`def ${name} `);
      expect(read(SMT_CORE_PATH)).toContain(`(define-fun ${name} `);
    }
  });

  test("every theorem about the core is in the axiom audit", () => {
    const audit = read("lean/ShipwrightKernel/VerifyAll.lean");
    const names = [
      ...read("lean/ShipwrightKernel/CoreTheorems.lean").matchAll(/^theorem (\w+)/gm),
    ].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(30);
    for (const name of names) {
      expect(audit).toContain(`#print axioms ShipwrightKernel.CoreTheorems.${name}\n`);
    }
  });
});
