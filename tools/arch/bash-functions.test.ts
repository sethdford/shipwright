import { expect, test } from "bun:test";
import { partsOf, scan, unusedFunctions } from "./bash-functions";

const LIB = `#!/usr/bin/env bash
# loner is only named in this comment
used() {
    helper "$1"
}
helper() { echo "$1"; }
loner() {
    if true; then { echo a; }; fi
    only_for_loner
}
only_for_loner() (
    echo b
)
run_first() { :; }
run_second() { :; }
`;

const texts = (start: string, more: Record<string, string> = {}) =>
  new Map(Object.entries({ "scripts/lib/a.sh": LIB, "scripts/start.sh": start, ...more }));

const A = "scripts/lib/a.sh";

test("every function in scripts/ has a caller that runs", async () => {
  expect(await scan()).toEqual([]);
});

test("a function counts as used through the functions that call it", () => {
  const found = unusedFunctions(texts('source lib/a.sh\nused "x"\nrun_first; run_second\n'));
  expect(found).toEqual([`${A}#loner`, `${A}#only_for_loner`]);
});

test("a name that ends in a variable stands for every function that starts so", () => {
  const found = unusedFunctions(texts('used x; loner\n"run_$STEP"\n'));
  expect(found).toEqual([]);
  expect(unusedFunctions(texts('used x; loner\necho "_$STEP"\n'))).toEqual([
    `${A}#run_first`,
    `${A}#run_second`,
  ]);
});

test("tests, comments and pages don't count as callers, workflows and src do", () => {
  const start = "used x; run_first; run_second\n# loner\n";
  const quiet = { "scripts/a-test.sh": "loner\n", "docs/a.md": "loner\n" };
  expect(unusedFunctions(texts(start, quiet))).toHaveLength(2);
  expect(unusedFunctions(texts(start, { ".github/workflows/a.yml": "run: loner\n" }))).toEqual([]);
  expect(unusedFunctions(texts(start, { "src/a.ts": 'run("loner")\n' }))).toEqual([]);
});

test("a function ends at its own closing line, so the code after it runs at the start", () => {
  const { functions, words } = partsOf("x.sh", "f() {\n  inner\n}\nafter\n");
  expect(functions.map((f) => f.name)).toEqual(["f"]);
  expect(functions[0]?.words.has("inner")).toBe(true);
  expect([words.has("after"), words.has("inner")]).toEqual([true, false]);
});
