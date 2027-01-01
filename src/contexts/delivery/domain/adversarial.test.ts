import { expect, test } from "bun:test";
import { type Attack, describeAttacks, describeStop } from "./adversarial";

const attack = (name: string, size = 1): Attack => ({
  path: `tests/${name}.test.ts`,
  claim: `${name} is wrong`,
  content: `test("${name}")\n${"x".repeat(size)}`,
});

test("the next build reads what to fix, and nothing for a person", () => {
  const said = describeAttacks([attack("limit")]);
  expect(said).toBe(
    "Adversarial review: 1 failing test(s) show a bug in the change. Fix the code, and add each test to the project.\n\n" +
      '### tests/limit.test.ts\nlimit is wrong\n```\ntest("limit")\nx\n```',
  );
});

test("a stop says what a person must do where a notice and where the log cut it", () => {
  const proven = ["a", "b", "c"].map((name) => attack(name, 15_000));
  for (const branch of ["feat/jwt", ""]) {
    const said = describeStop(proven, branch);
    const [first = ""] = said.split("\n");
    expect(first.length).toBeLessThanOrEqual(300);
    expect(first).toContain("3 failing test(s)");
    // The log keeps the last 4000 characters, and the record for the next run on the issue 1200.
    for (const part of [first, said.slice(-1200)]) {
      expect(part).toContain("person must");
      expect(part).toContain("`shipwright pipeline resume`");
    }
    for (const a of proven) {
      expect(said).toContain(`### ${a.path}\n${a.claim}\n`);
      expect(said.slice(-1200)).toContain(a.path);
    }
    expect(said).toContain(branch ? "On branch `feat/jwt`" : "On the run's branch");
  }
});
