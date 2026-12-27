import { describe, expect, test } from "bun:test";
import {
  assessProgress,
  DEFAULT_PROGRESS_POLICY,
  type IterationSnapshot,
  movedTests,
} from "./progress";

const snap = (index: number, over: Partial<IterationSnapshot> = {}): IterationSnapshot => ({
  index,
  passingTests: null,
  failingTests: ["suite"],
  diffLines: 2,
  newCommits: 0,
  errorFingerprint: null,
  loopCompleteClaimed: false,
  ...over,
});

describe("assessProgress (W2-05, #8593)", () => {
  test("no test movement + repeated error -> stalled", () => {
    const history = [1, 2, 3, 4].map((i) => snap(i, { errorFingerprint: "execution:abc" }));
    expect(assessProgress(history, DEFAULT_PROGRESS_POLICY).kind).toBe("stalled");
  });

  test("diff growth and commits alone do not count as progress", () => {
    const history = [1, 2, 3, 4].map((i) => snap(i, { diffLines: i * 40, newCommits: i }));
    expect(assessProgress(history, DEFAULT_PROGRESS_POLICY).kind).toBe("stalled");
  });

  test("a shrinking failing set is progress", () => {
    const history = [
      snap(1, { failingTests: ["a", "b"] }),
      snap(2, { failingTests: ["a", "b"] }),
      snap(3, { failingTests: ["a"] }),
    ];
    expect(assessProgress(history, DEFAULT_PROGRESS_POLICY).kind).toBe("progressing");
  });

  test("two quiet iterations are a plateau, not a stall", () => {
    const history = [
      snap(1, { failingTests: ["a"] }),
      snap(2, { failingTests: ["a"] }),
      snap(3, { failingTests: ["a"] }),
    ];
    expect(assessProgress(history, { stallIterations: 4, repeatFingerprint: 9 }).kind).toBe(
      "plateau",
    );
  });

  test("a completion claim with red tests is not converged", () => {
    const history = [snap(1, { failingTests: ["a"], loopCompleteClaimed: true })];
    expect(assessProgress(history, DEFAULT_PROGRESS_POLICY).kind).not.toBe("converged");
  });

  test("a completion claim with green tests is converged", () => {
    const history = [snap(1, { passingTests: 10, failingTests: [], loopCompleteClaimed: true })];
    expect(assessProgress(history, DEFAULT_PROGRESS_POLICY).kind).toBe("converged");
  });

  test("an empty history is progressing, not stalled", () => {
    expect(assessProgress([], DEFAULT_PROGRESS_POLICY).kind).toBe("progressing");
  });
});

describe("movedTests & parseSnapshots", () => {
  test("the first measured passing count counts as movement", () => {
    expect(movedTests(snap(1), snap(2, { passingTests: 5 }))).toBe(true);
  });

  test("an unchanged failing set and count is not movement", () => {
    expect(movedTests(snap(1, { passingTests: 5 }), snap(2, { passingTests: 5 }))).toBe(false);
  });
});
