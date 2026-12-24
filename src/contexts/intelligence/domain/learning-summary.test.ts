import { describe, expect, test } from "bun:test";
import type { RunStatus, RunSummary } from "../../../shared/kernel/run-summary";
import { learningJson, renderLearningLines, summarizeLearning } from "./learning-summary";

const day = (i: number): string => `2026-03-${String(i + 1).padStart(2, "0")}`;

function run(i: number, status: RunStatus): RunSummary {
  return {
    id: `r${i}`,
    status,
    merged: false,
    stages: [],
    selfHealCycles: 0,
    startedAt: `${day(i)}T10:00:00Z`,
    lastTs: `${day(i)}T11:00:00Z`,
    durationS: 60,
    costUsd: 0,
  };
}

/** s = success, f = failure, r = running, w = waiting, x = stopped; oldest first. */
function mk(spec: string): RunSummary[] {
  const map: Record<string, RunStatus> = {
    s: "success",
    f: "failure",
    r: "running",
    w: "waiting",
    x: "stopped",
  };
  return [...spec].map((c, i) => run(i, map[c] as RunStatus));
}

describe("learning summary", () => {
  test("AC-1: keeps only finished runs, last 10, oldest to newest; counts all finished", () => {
    const l = summarizeLearning(mk("sfrswxf"));
    expect(l.trend.runs).toEqual(["success", "failure", "success", "failure"]);
    expect(l.finishedRuns).toBe(4);

    const big = summarizeLearning(mk("ffsssssssssf"));
    expect(big.trend.runs.length).toBe(10);
    expect(big.finishedRuns).toBe(12);
    expect(big.trend.runs[0]).toBe("success");
    expect(big.trend.runs[9]).toBe("failure");
  });

  test("AC-2: improving gives ↑", () => {
    expect(summarizeLearning(mk("fffsfsssss")).trend.arrow).toBe("↑");
    expect(summarizeLearning(mk("ffffsssss")).trend.arrow).not.toBe("↓");
  });

  test("AC-2: worsening gives ↓", () => {
    expect(summarizeLearning(mk("sssssfsfff")).trend.arrow).toBe("↓");
  });

  test("AC-2: flat gives →", () => {
    expect(summarizeLearning(mk("ssssssssss")).trend.arrow).toBe("→");
    expect(summarizeLearning(mk("sfsfssfsfs")).trend.arrow).toBe("→");
  });

  test("AC-3: first run date is the date of the oldest finished run", () => {
    expect(summarizeLearning(mk("rsfs")).firstRunDate).toBe(day(1));
    expect(summarizeLearning(mk("sfs")).firstRunDate).toBe(day(0));
    expect(summarizeLearning(mk("rw")).firstRunDate).toBeNull();
  });

  test("AC-4: fewer than 10 runs work without error", () => {
    const three = summarizeLearning(mk("ffs"));
    expect(three.trend.runs.length).toBe(3);
    expect(three.finishedRuns).toBe(3);
    expect(["↑", "↓", "→"]).toContain(three.trend.arrow as string);

    const one = summarizeLearning(mk("s"));
    expect(one.trend.runs).toEqual(["success"]);
    expect(one.finishedRuns).toBe(1);
    expect(one.trend.arrow).toBeNull();
    expect(() => renderLearningLines(one)).not.toThrow();
  });

  test("AC-5: empty history gives empty values, null JSON fields and a no-data line", () => {
    const l = summarizeLearning([]);
    expect(l.trend.runs).toEqual([]);
    expect(l.trend.arrow).toBeNull();
    expect(l.finishedRuns).toBe(0);
    expect(l.firstRunDate).toBeNull();

    const j = learningJson(l) as {
      trend: { runs: unknown[]; arrow: unknown };
      finished_runs: number;
      first_run_date: unknown;
    };
    expect(j.trend.runs).toEqual([]);
    expect(j.trend.arrow).toBeNull();
    expect(j.finished_runs).toBe(0);
    expect(j.first_run_date).toBeNull();

    const text = renderLearningLines(l).join("\n");
    expect(text.toLowerCase()).toContain("no ");
  });

  test("AC-5: JSON carries the same numbers for a non-empty history", () => {
    const j = learningJson(summarizeLearning(mk("fffsfsssss"))) as {
      trend: { arrow: string };
      finished_runs: number;
      first_run_date: string;
    };
    expect(j.finished_runs).toBe(10);
    expect(j.first_run_date).toBe(day(0));
    expect(j.trend.arrow).toBe("↑");
  });
});
