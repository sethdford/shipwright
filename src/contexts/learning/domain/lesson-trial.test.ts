import { describe, expect, test } from "bun:test";
import { evaluateLessonTrial, isControlRun, renderLessonTrial } from "./lesson-trial";
import type { LessonRecord } from "./run-lessons";

function runs(shown: boolean, count: number, successes: number): LessonRecord[] {
  return Array.from({ length: count }, (_, i) => {
    const base = { repo: "o/r", runId: `${shown}-${i}`, at: "" };
    return [
      { ...base, kind: "offer" as const, shown, signatures: ["s"] },
      { ...base, kind: "result" as const, success: i < successes, repairs: 1, costUsd: 2 },
    ];
  }).flat();
}

describe("the lesson trial", () => {
  test("withholds lessons from about one run in five, always the same ones", () => {
    const ids = Array.from({ length: 2000 }, (_, i) => `pipeline-${1_766_000_000_000 + i * 7919}`);
    const control = ids.filter(isControlRun);
    expect(control.length).toBeGreaterThan(320);
    expect(control.length).toBeLessThan(480);
    expect(ids.filter(isControlRun)).toEqual(control);
  });

  test("claims nothing until both groups are large enough", () => {
    const t = evaluateLessonTrial([...runs(true, 100, 100), ...runs(false, 19, 0)]);
    expect(t.verdict).toBe("too few runs");
    expect(renderLessonTrial(t)).toContain("Too few runs to tell");
  });

  test("says helps, hurts or no clear difference from the interval", () => {
    const of = (a: number, b: number) =>
      evaluateLessonTrial([...runs(true, 100, a), ...runs(false, 25, b)]);
    expect(of(90, 12).verdict).toBe("helps");
    expect(of(40, 22).verdict).toBe("hurts");
    expect(of(80, 19).verdict).toBe("no clear difference");
    const t = of(90, 12);
    expect(t.gain).toBeCloseTo(0.42);
    // Newcombe's method 10 for 90/100 against 12/25.
    expect(t.low).toBeCloseTo(0.219, 2);
    expect(t.high).toBeCloseTo(0.601, 2);
  });

  test("ignores runs that no lesson matched and runs that have not ended", () => {
    const lone: LessonRecord[] = [
      { repo: "o/r", runId: "x", at: "", kind: "result", success: true, repairs: 0, costUsd: 1 },
      { repo: "o/r", runId: "y", at: "", kind: "offer", shown: true, signatures: ["s"] },
    ];
    const t = evaluateLessonTrial(lone);
    expect([t.shown.runs, t.control.runs]).toEqual([0, 0]);
  });
});
