import { describe, expect, test } from "bun:test";
import {
  foldLessons,
  type LessonRecord,
  matchLessons,
  type RepairRecord,
  renderRunLessons,
  symptomOf,
  symptomSignature,
} from "./run-lessons";

const at = "2026-12-22T12:00:00.000Z";
const base = { repo: "o/r", runId: "r1", at };

function repair(symptom: string, fix: string, files: string[] = ["src/a.ts"]): RepairRecord {
  const signature = symptomSignature(symptom);
  return { ...base, kind: "repair", stage: "test", signature, symptom, fix, files };
}

const JWT = repair(
  "rejects expired token | TypeError: decodeJwt(...).exp is undefined",
  "Read exp from the payload after verifying the signature, not from the header.",
  ["src/auth/jwt.ts"],
);
const CSV = repair(
  "exports rows | Expected: 'a;b' | Received: 'a,b'",
  "Pass the locale's list separator to the csv writer.",
  ["src/export/csv.ts"],
);

describe("symptomOf", () => {
  test("names the failed test and the cause in the output of common runners", () => {
    const cases: [string, string][] = [
      [
        "bun test v1\nerror: expect(received).toBe(expected)\nExpected: 3\n(fail) adds [1.02ms]\n 1 fail\nRan 1 test",
        "adds | error: expect(received).toBe(expected) | Expected: 3",
      ],
      [
        "E   AssertionError: assert 1 == 2\nFAILED tests/test_a.py::test_x\n1 failed in 0.1s",
        "tests/test_a.py::test_x | E AssertionError: assert 1 == 2",
      ],
      [
        "--- FAIL: TestX (0.00s)\n    x_test.go:9: got 1, want 2\nFAIL\nexit status 1",
        "TestX | x_test.go:9: got 1, want 2",
      ],
      [
        "  ● math › adds\n    expect(received).toBe(expected)\nTests: 1 failed, 1 total",
        "math › adds | expect(received).toBe(expected)",
      ],
      [
        'src/x.ts(3,1): error TS2345: not assignable\nerror: script "typecheck" exited with code 2',
        "src/x.ts(3,1): error TS2345: not assignable",
      ],
    ];
    for (const [output, symptom] of cases) expect(symptomOf(output)).toBe(symptom);
  });

  test("is null when the output says nothing about the cause", () => {
    for (const s of ["", "FAIL", "error: script exited with code 1", "3 fail\nRan 9 tests"]) {
      expect(symptomOf(s)).toBeNull();
    }
  });

  test("two failures of one kind in different tests are different failures", () => {
    const of = (name: string) =>
      symptomSignature(symptomOf(`error: expect(received).toBe(expected)\n(fail) ${name}`) ?? "");
    expect(of("adds")).not.toBe(of("subtracts"));
    expect(of("adds")).toBe(of("adds"));
  });
});

describe("foldLessons", () => {
  test("merges repeats of one failure and keeps the latest fix", () => {
    const again = { ...JWT, runId: "r2", fix: "Use verifyJwt; it returns the payload." };
    const [lesson, ...rest] = foldLessons([JWT, again]);
    expect(rest).toEqual([]);
    expect(lesson).toMatchObject({ repairs: 2, fix: again.fix, recurred: 0 });
  });

  test("counts a failure against a lesson only after the lesson was shown in that run", () => {
    const failure = (runId: string): LessonRecord => ({
      ...{ ...base, runId, kind: "failure", signature: JWT.signature },
    });
    const offer = (runId: string, shown: boolean): LessonRecord => ({
      ...{ ...base, runId, kind: "offer", shown, signatures: [JWT.signature] },
    });
    const log = [JWT, failure("r2"), offer("r2", true), offer("r3", false), failure("r3")];
    expect(foldLessons(log)[0]?.recurred).toBe(0);
    expect(foldLessons([...log, failure("r2")])[0]?.recurred).toBe(1);
  });
});

describe("matchLessons", () => {
  const lessons = foldLessons([JWT, CSV]);
  const fixes = (q: Parameters<typeof matchLessons>[1]) =>
    matchLessons(lessons, q).map((l) => l.fix);

  test("finds a lesson for a related task without any label", () => {
    expect(fixes({ task: "Refresh an expired JWT token before the request" })).toEqual([JWT.fix]);
    expect(fixes({ task: "Let people choose the separator of the csv export" })).toEqual([CSV.fix]);
  });

  test("offers nothing for an unrelated task or failure", () => {
    expect(fixes({ task: "Make the dashboard sidebar collapsible on phones" })).toEqual([]);
    expect(fixes({ error: "(fail) sidebar\nerror: Cannot find element .sidebar" })).toEqual([]);
    expect(fixes({ error: "3 fail" })).toEqual([]);
  });

  test("finds the same failure again, and a similar one in another test", () => {
    const same = "(fail) rejects expired token [3ms]\nTypeError: decodeJwt(...).exp is undefined";
    expect(fixes({ error: same })).toEqual([JWT.fix]);
    const near = "(fail) refresh rejects old token\nTypeError: decodeJwt(...).exp is undefined";
    expect(fixes({ error: near })).toEqual([JWT.fix]);
  });

  test("stops offering a lesson that keeps failing to help", () => {
    const [jwt] = lessons;
    if (!jwt) throw new Error("no lesson");
    const task = "Refresh an expired JWT token";
    expect(matchLessons([{ ...jwt, recurred: 1 }], { task })).toHaveLength(1);
    expect(matchLessons([{ ...jwt, recurred: 2 }], { task })).toEqual([]);
    expect(matchLessons([{ ...jwt, repairs: 5, recurred: 2 }], { task })).toHaveLength(1);
  });
});

test("the prompt text names the files only after a failure", () => {
  const lessons = foldLessons([JWT]);
  expect(renderRunLessons(lessons, false)).not.toContain("src/auth/jwt.ts");
  expect(renderRunLessons(lessons, true)).toContain("src/auth/jwt.ts");
  expect(renderRunLessons([], true)).toBe("");
});
