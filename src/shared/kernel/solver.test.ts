import { expect, test } from "bun:test";
import { allOf, runZ3, solverAnswer } from "./solver";

test("the first line is the answer", () => {
  expect(solverAnswer("unsat\n")).toBe("unsat");
  expect(solverAnswer("\n sat\r\n(model)\n")).toBe("sat");
});

test("an answer after an error or an unsupported command proves nothing", () => {
  expect(solverAnswer('(error "line 3: unknown constant x")\nunsat\n')).toBe("unknown");
  expect(solverAnswer("unsupported\nunsat\n")).toBe("unknown");
  for (const text of ["", "unknown\n", "timeout\n", "unsatisfied\n"]) {
    expect(solverAnswer(text)).toBe("unknown");
  }
});

test("asks z3 through standard input", async () => {
  const calls: unknown[] = [];
  const done = { exitCode: 0, stdout: "sat\n", stderr: "", timedOut: false };
  const run = async (...call: unknown[]) => {
    calls.push(call);
    return done;
  };
  expect(await runZ3({ run }, "(check-sat)")).toEqual(done);
  await runZ3({ run }, "(check-sat)", 5);
  expect(calls).toEqual([
    [["z3", "-in"], { stdin: "(check-sat)", timeoutMs: 15_000 }],
    [["z3", "-in"], { stdin: "(check-sat)", timeoutMs: 5 }],
  ]);
});

test("a machine without z3 gives no answer instead of an exception", async () => {
  const result = await runZ3({ run: () => Promise.reject(new Error("ENOENT")) }, "(check-sat)");
  expect(result.exitCode).toBe(127);
  expect(solverAnswer(result.stdout)).toBe("unknown");
});

test("allOf joins terms", () => {
  expect([[], ["a"], ["a", "b"]].map(allOf)).toEqual(["true", "a", "(and a b)"]);
});
