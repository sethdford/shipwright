import { describe, expect, test } from "bun:test";
import { parseFailedTests } from "./failed-tests";
import { evaluateTestGateDiff } from "./loop-state";

/** Real output of each runner (Bun 1.4, Vitest 5.1, Jest, pytest 9.1, Go), shortened. */
const RUNNERS = {
  bun: {
    output:
      "sum.test.js:\nerror: expect(received).toBe(expected)\n(fail) sum > adds [0.90ms]\n\nb/x.test.ts:\n(fail) top\n\n 1 pass\n 2 fail\n 3 expect() calls",
    names: ["sum.test.js > sum > adds", "b/x.test.ts > top"],
    unrun: "",
    broken: "\n 2 pass\n 2 fail\n 1 error\n",
  },
  vitest: {
    output:
      " ❯ a.test.ts (3 tests | 2 failed) 13ms\n     × adds 8ms\n⎯⎯ Failed Tests 2 ⎯⎯\n FAIL  a.test.ts > sum > adds\nAssertionError: expected 1 to be 2\n FAIL  a.test.ts > top - x > y\n Test Files  1 failed (1)\n      Tests  2 failed | 1 passed (3)",
    names: ["a.test.ts > sum > adds", "a.test.ts > top - x > y"],
    unrun: "\n⎯⎯ Failed Suites 1 ⎯⎯\n FAIL  b.test.ts [ b.test.ts ]",
    broken: "\n Errors  1 error",
  },
  jest: {
    output:
      "FAIL ./a.test.js\n  ● sum › adds\n    expect(received).toBe(expected)\n  ● top\n    Expected: 3\nTest Suites: 1 failed, 1 total\nTests:       2 failed, 2 total",
    names: ["a.test.js > sum › adds", "a.test.js > top"],
    unrun: "\nFAIL ./b.test.js\n  ● Test suite failed to run\n",
    broken: "\nTests:       1 failed, 1 total",
  },
  pytest: {
    output:
      "=== short test summary info ===\nFAILED test_a.py::test_x[1] - assert 1 == 2\nFAILED test_a.py::test_x[a - b] - AssertionError: assert 'a - b' == 2\n==== 2 failed, 1 passed in 0.04s ====",
    names: ["test_a.py::test_x[1]", "test_a.py::test_x[a - b]"],
    unrun: "\nERROR test_b.py - ImportError: no x",
    broken: "\n=== 1 error in 0.13s ===",
  },
  go: {
    output:
      "--- FAIL: TestA (0.00s)\n    --- FAIL: TestA/sub_one (0.00s)\n        a_test.go:3: got 1, want 2\nFAIL\nFAIL\tx/a\t0.005s\nok  \tx/b\t0.1s\nFAIL",
    names: ["x/a > TestA", "x/a > TestA/sub_one"],
    unrun: "\nFAIL\tx/c [build failed]",
    broken: "\npanic: runtime error\nFAIL\tx/d\t0.1s",
  },
  cargo: {
    output:
      "running 3 tests\ntest a::adds ... FAILED\ntest a::ok ... ok\ntest b ... FAILED\n\ntest result: FAILED. 1 passed; 2 failed; 0 ignored\n\nerror: test failed, to rerun pass `--lib`\nerror: 1 target failed:\n    `--lib`",
    names: ["a::adds", "b"],
    unrun: "",
    broken: '\nerror: could not compile `x` (test "y") due to 1 previous error',
  },
  maven: {
    output:
      "[ERROR] Tests run: 3, Failures: 1, Errors: 1, Skipped: 0, Time elapsed: 0.05 s <<< FAILURE! -- in x.ATest\n[ERROR] x.ATest.adds -- Time elapsed: 0.01 s <<< FAILURE!\n[ERROR] x.ATest.opens -- Time elapsed: 0.01 s <<< ERROR!\n[ERROR] Tests run: 3, Failures: 1, Errors: 1, Skipped: 0",
    names: ["x.ATest.adds", "x.ATest.opens"],
    unrun:
      "\n[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.5.2:test (default-test) on project a: There are test failures.\n[ERROR] Failed to execute goal on project ui: Could not resolve dependencies for project x:ui:jar:1.0",
    broken: "\n[ERROR] COMPILATION ERROR : ",
  },
  gradle: {
    output:
      "ATest > adds() FAILED\n    org.opentest4j.AssertionFailedError at ATest.java:9\n\nATest > Nested > opens() FAILED\n\n3 tests completed, 2 failed",
    names: ["ATest > adds()", "ATest > Nested > opens()"],
    unrun:
      "\n* What went wrong:\nExecution failed for task ':a:test'.\n> There were failing tests. See the report at: file:///x\n\n* What went wrong:\nCould not determine the dependencies of task ':ui:nodeSetup'.\n> No cached version of org.nodejs:node:22.13.0 available for offline mode.",
    broken: "\nExecution failed for task ':b:compileTestJava'.",
  },
} as const;

describe.each(Object.entries(RUNNERS))("%s", (_runner, { output, names, unrun, broken }) => {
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

  // Without this, one broken test file kept every change to the project from being finished.
  test("forgives a file that the base could not run either, and no other", () => {
    const now = output.replace(" in 0.04s", ", 1 error in 0.04s") + unrun;
    expect(evaluateTestGateDiff(false, now, now, true).verdict).toBe("preexisting");
    if (unrun === "") return;
    const added = evaluateTestGateDiff(false, now, output, true);
    expect(added).toMatchObject({ passed: false, verdict: "new-failures" });
    expect(added.newFailures).toHaveLength(1);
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
    ] as const) {
      const { output } = RUNNERS[runner];
      expect(evaluateTestGateDiff(false, output, output, true, [locked]).passed).toBe(false);
    }
  });
});

/** What `turbo test --continue` prints, from a project of 20 packages whose databases were not there. */
const turbo = (failed: string, successful: number, lines: readonly string[]) =>
  [
    "   • Packages in scope: @x/keys, @x/core, x",
    "@x/core:test: ok",
    ...lines,
    `ERROR  @x/keys#test: command (/r/keys) pnpm run test exited (1)`,
    "",
    ` Tasks:    ${successful} successful, 3 total`,
    `Failed:    ${failed}`,
  ].join("\n");
const KEYS = [
  "@x/keys:test:  FAIL  src/a.test.ts [ src/a.test.ts ]",
  "@x/keys:test: ⎯⎯ Failed Suites 1 ⎯⎯",
];
const X = [
  "x:test:  FAIL  src/a.test.ts > opens a database",
  "@x/core:test: more",
  "x:test:       Tests  1 failed | 9 passed (10)",
];

describe("turborepo", () => {
  const both = turbo("@x/keys#test, x#test", 1, [...KEYS, ...X]);

  test("names the failures of every package with its task", () => {
    const r = parseFailedTests(both);
    expect([...r.names]).toEqual([
      "src/a.test.ts > (could not run) [@x/keys:test]",
      "src/a.test.ts > opens a database [x:test]",
    ]);
    expect(r.complete).toBe(true);
    expect(evaluateTestGateDiff(false, both, both, true).verdict).toBe("preexisting");
  });

  test("the same file in another package is a new failure", () => {
    const base = turbo("@x/keys#test", 2, KEYS);
    expect(evaluateTestGateDiff(false, both, base, true).newFailures).toEqual([
      "src/a.test.ts > opens a database [x:test]",
    ]);
  });

  test("excuses nothing when a failed task names no test, or a task never ran", () => {
    for (const now of [
      turbo("@x/keys#test, x#test", 1, KEYS),
      turbo("@x/keys#test", 1, KEYS),
      both.replace(/ Tasks:.*\n/, ""),
    ]) {
      expect(evaluateTestGateDiff(false, now, now, true).verdict).toBe("fail-closed");
    }
  });

  test("a failure in a locked acceptance test is never forgiven", () => {
    expect(evaluateTestGateDiff(false, both, both, true, ["packages/x/src/a.test.ts"]).passed).toBe(
      false,
    );
  });
});

describe("cargo", () => {
  test("an answer that stops at the first failing test program excuses nothing", () => {
    const { output } = RUNNERS.cargo;
    const early = output.slice(0, output.indexOf("error: 1 target"));
    expect(evaluateTestGateDiff(false, early, early, true).verdict).toBe("fail-closed");
  });
});

describe("pytest", () => {
  test("a setup that failed is named with its whole parameter and without the reason", () => {
    const { names } = parseFailedTests(
      "ERROR t/test_a.py::test_x[a - b] - OSError: no - way\nERROR t/test_b.py\n== 2 errors in 0.10s ==",
    );
    expect([...names]).toEqual([
      "t/test_a.py::test_x[a - b] > (could not run)",
      "t/test_b.py > (could not run)",
    ]);
  });
});

describe("a Gradle build that this machine cannot start", () => {
  const cannot = (task: string) =>
    `* What went wrong:\nExecution failed for task '${task}'.\n> No network`;

  test("is forgiven when the base cannot start it either, for the same reason", () => {
    const verdict = (now: string, base: string) =>
      evaluateTestGateDiff(false, now, base, true).verdict;
    expect(verdict(cannot(":ui:node"), cannot(":ui:node"))).toBe("preexisting");
    expect(verdict(cannot(":core:jar"), cannot(":ui:node"))).toBe("new-failures");
    expect(verdict(cannot(":ui:node"), "")).toBe("new-failures");
  });
});

describe("a locked Go test", () => {
  const old = "--- FAIL: TestOld (0.00s)\nFAIL\nFAIL\tx/a\t0.1s\nFAIL";
  const both = `--- FAIL: TestNew (0.00s)\n${old}`;
  const unrun = "FAIL\tx/a [build failed]\nFAIL";
  const verdict = (now: string, base: string, locked = "lib/a/new_test.go") =>
    evaluateTestGateDiff(false, now, base, true, [locked]).verdict;

  test("is not forgiven: the base runs without it", () => {
    expect(verdict(both, old)).toBe("new-failures");
  });

  test("leaves the old failures of its own package forgiven", () => {
    expect(verdict(old, old)).toBe("preexisting");
  });

  test("never ran in a package that does not build, whatever the base did", () => {
    expect(verdict(unrun, unrun)).toBe("new-failures");
    expect(verdict(unrun, unrun, "new_test.go")).toBe("new-failures");
    expect(verdict(unrun, unrun, "lib/b/new_test.go")).toBe("preexisting");
  });
});
