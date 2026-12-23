import { expect, test } from "bun:test";
import {
  foldLessons,
  matchLessons,
  symptomOf,
} from "../../../src/contexts/learning/domain/run-lessons";
import { signatureOf } from "./compare";
import { LESSON_ISSUES } from "./issues";
import { type Built, compared, costDifference, readRun } from "./result";

const lessons = foldLessons(
  LESSON_ISSUES.flatMap((issue) => {
    const { past, name } = issue;
    const [signature, symptom] = [signatureOf(issue), past && symptomOf(past.error)];
    if (!past || !signature || !symptom) return [];
    const { fix, files } = past;
    const run = { repo: "shop", runId: name, at: "", stage: "test" };
    return [{ ...run, kind: "repair" as const, signature, symptom, fix, files }];
  }),
);

test("each issue that an earlier lesson applies to is offered that lesson", () => {
  expect(lessons).toHaveLength(6);
  for (const issue of LESSON_ISSUES.filter((i) => i.past)) {
    const found = matchLessons(lessons, { task: `${issue.title}\n${issue.body}` });
    expect([issue.name, found.map((l) => l.signature)]).toEqual([
      issue.name,
      expect.arrayContaining([signatureOf(issue)]),
    ]);
  }
});

const run = (side: Built["side"], round: number, costUsd: number, wrong: string | null): Built => ({
  ...{ issue: "a", side, round, wrong, broken: false, iterations: 1, repairs: 0 },
  ...{ costUsd, seconds: 60, given: side === "with" },
});

test("the summary counts right answers on each side and compares cost in pairs", () => {
  const all = [
    run("with", 1, 0.3, null),
    run("without", 1, 0.5, "no"),
    run("with", 2, 0.4, null),
    run("without", 2, 0.4, null),
  ];
  const text = compared([...all, { ...run("with", 3, 0, "no sign-in"), broken: true }]);
  expect(text).toContain("with     lessons: 2 of 2 right");
  expect(text).toContain("without  lessons: 1 of 2 right");
  expect(text).toContain("too few runs");
  expect(text).toContain("Broken runs, left out: 1");
  expect(costDifference(all).mean).toBeCloseTo(-0.1);
});

test("a run's journal tells its iterations and whether the lesson was given", () => {
  const entry = (type: string, data = {}) => ({ stream: "s", type, at: 0, data });
  const offer = { kind: "offer", shown: true, signatures: ["x", "y"] };
  const journal = [
    entry("learning.run-lesson", offer),
    entry("loop.iteration"),
    entry("loop.iteration"),
    entry("stage.failed"),
    entry("daemon.reap", { duration_s: 80 }),
  ];
  const seen = { iterations: 2, repairs: 1, offered: true, seconds: 80 };
  expect(readRun(journal, "y")).toEqual({ ...seen, given: true });
  expect(readRun(journal, "z")).toEqual({ ...seen, given: false });
});
