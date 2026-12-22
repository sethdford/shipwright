import { describe, expect, test } from "bun:test";
import { parseFailedTests } from "./failed-tests";
import { evaluateTestGateDiff } from "./loop-state";

/** Real output of each runner (Bun 1.4, Vitest 5.1, Jest, pytest 9.1, Go), shortened. */
const RUNNERS = {
  bun: {
    output:
      "sum.test.js:\nerror: expect(received).toBe(expected)\n(fail) sum > adds [0.90ms]\n\nb/x.test.ts:\n(fail) top\n\n 1 pass\n 2 fail\n 3 expect() calls",
    names: ["sum.test.js > sum > adds", "b/x.test.ts > top"],
    broken: "\n 2 pass\n 2 fail\n 1 error\n",
  },
  vitest: {
    output:
      " ❯ a.test.ts (3 tests | 2 failed) 13ms\n     × adds 8ms\n⎯⎯ Failed Tests 2 ⎯⎯\n FAIL  a.test.ts > sum > adds\nAssertionError: expected 1 to be 2\n FAIL  a.test.ts > top - x > y\n Test Files  1 failed (1)\n      Tests  2 failed | 1 passed (3)",
    names: ["a.test.ts > sum > adds", "a.test.ts > top - x > y"],
    broken: "\n⎯⎯ Failed Suites 1 ⎯⎯\n FAIL  b.test.ts [ b.test.ts ]",
  },
  jest: {
    output:
      "FAIL ./a.test.js\n  ● sum › adds\n    expect(received).toBe(expected)\n  ● top\n    Expected: 3\nTest Suites: 1 failed, 1 total\nTests:       2 failed, 2 total",
    names: ["a.test.js > sum › adds", "a.test.js > top"],
    broken: "\nFAIL ./b.test.js\n  ● Test suite failed to run\n",
  },
  pytest: {
    output:
      "=== short test summary info ===\nFAILED test_a.py::test_x[1] - assert 1 == 2\nFAILED test_a.py::test_x[a - b] - AssertionError: assert 'a - b' == 2\n==== 2 failed, 1 passed in 0.04s ====",
    names: ["test_a.py::test_x[1]", "test_a.py::test_x[a - b]"],
    broken: "\nERROR test_b.py\n=== 2 failed, 1 passed, 1 error in 0.13s ===",
  },
  go: {
    output:
      "--- FAIL: TestA (0.00s)\n    --- FAIL: TestA/sub_one (0.00s)\n        a_test.go:3: got 1, want 2\nFAIL\nFAIL\tx/a\t0.005s\nok  \tx/b\t0.1s\nFAIL",
    names: ["x/a > TestA", "x/a > TestA/sub_one"],
    broken: "\nFAIL\tx/c [build failed]",
  },
} as const;

describe.each(Object.entries(RUNNERS))("%s", (_runner, { output, names, broken }) => {
  test("names every failed test", () => {
    const r = parseFailedTests(output);
    expect([...r.names].sort()).toEqual([...names].sort());
    expect(r.complete).toBe(true);
  });

  test("forgives a failure that the base commit already had", () => {
    expect(evaluateTestGateDiff(false, output, output, true).verdict).toBe("preexisting");
  });

  test("blocks a failure that the base commit did not have", () => {
    const passing = evaluateTestGateDiff(false, output, "", true);
    expect(passing).toMatchObject({ passed: false, verdict: "new-failures" });
    expect(passing.newFailures).toHaveLength(2);
  });

  test("forgives nothing when some tests could not run", () => {
    const now = output + broken;
    expect(evaluateTestGateDiff(false, now, now, true).verdict).toBe("fail-closed");
  });
});

describe("parseFailedTests", () => {
  test("is incomplete when the runner counts more failures than it names", () => {
    const { output } = RUNNERS.bun;
    expect(parseFailedTests(output.replace("2 fail", "3 fail")).complete).toBe(false);
    // The start of the output is cut off.
    expect(parseFailedTests(output.slice(output.indexOf("b/x"))).complete).toBe(false);
  });

  test("is incomplete for a runner it does not know", () => {
    expect(parseFailedTests("3 examples, 1 failure").complete).toBe(false);
    expect(parseFailedTests("").complete).toBe(false);
  });

  test("a failure in a locked acceptance test is never forgiven", () => {
    for (const [runner, locked] of [
      ["bun", "sum.test.js"],
      ["vitest", "tests/a.test.ts"],
      ["pytest", "test_a.py"],
      ["go", "a/a_test.go"],
    ] as const) {
      const { output } = RUNNERS[runner];
      expect(evaluateTestGateDiff(false, output, output, true, [locked]).passed).toBe(false);
    }
  });
});
