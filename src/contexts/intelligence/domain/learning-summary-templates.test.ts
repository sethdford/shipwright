import { describe, expect, test } from "bun:test";
import type { RunStatus, RunSummary } from "../../../shared/kernel/run-summary";
import { learningJson, renderLearningLines, summarizeLearning } from "./learning-summary";

/** Each entry is "<template>:<s|f|r>" in order, oldest first. */
function mk(spec: string[]): RunSummary[] {
  const map: Record<string, RunStatus> = { s: "success", f: "failure", r: "running" };
  return spec.map((e, i) => {
    const [tpl, st] = e.split(":");
    const d = `2026-03-${String(i + 1).padStart(2, "0")}`;
    return {
      id: `r${i}`,
      status: map[st as string] as RunStatus,
      pipeline: tpl,
      merged: false,
      stages: [],
      selfHealCycles: 0,
      startedAt: `${d}T10:00:00Z`,
      lastTs: `${d}T11:00:00Z`,
      durationS: 60,
      costUsd: 0,
    };
  });
}

type Stat = { template: string; runs: number; successes: number; rate: number };
const tpls = (spec: string[]): Stat[] =>
  (summarizeLearning(mk(spec)) as unknown as { templates: Stat[] }).templates;

const MIXED = [
  "standard:s",
  "standard:s",
  "standard:s",
  "standard:s",
  "standard:f",
  "fast:s",
  "fast:f",
  "full:s",
  "full:r",
];

describe("best template", () => {
  test("AC-1: groups finished runs per template and sorts by rate", () => {
    const t = tpls(MIXED);
    expect(t.map((x) => x.template)).toEqual(["full", "standard", "fast"]);
    expect(t.map((x) => [x.runs, x.successes])).toEqual([
      [1, 1],
      [5, 4],
      [2, 1],
    ]);
    expect(t.map((x) => x.rate)).toEqual([1, 0.8, 0.5]);

    const t2 = tpls(["a:f", "b:s", "b:f", "b:s"]);
    expect(t2.map((x) => x.template)).toEqual(["b", "a"]);
    expect(t2[0]?.rate).toBeCloseTo(2 / 3);
    expect(t2[1]?.rate).toBe(0);
  });

  test("AC-2: a tie keeps both templates in a stable order; a single run works", () => {
    const a = tpls(["x:s", "x:f", "y:s", "y:f", "z:s"]);
    const b = tpls(["z:s", "y:f", "y:s", "x:f", "x:s"]);
    expect(a.map((s) => s.template)[0]).toBe("z");
    expect(a.length).toBe(3);
    expect(a.map((s) => s.template)).toEqual(b.map((s) => s.template));
    const single = tpls(["solo:f"]);
    expect(single).toEqual([{ template: "solo", runs: 1, successes: 0, rate: 0 }]);
  });

  test("AC-3: JSON has templates[] with template, runs, successes, rate", () => {
    const j = learningJson(summarizeLearning(mk(MIXED))) as { templates: Stat[] };
    expect(j.templates).toEqual([
      { template: "full", runs: 1, successes: 1, rate: 1 },
      { template: "standard", runs: 5, successes: 4, rate: 0.8 },
      { template: "fast", runs: 2, successes: 1, rate: 0.5 },
    ]);
  });

  test("AC-4: text shows each rate next to its run count, in order", () => {
    const lines = renderLearningLines(summarizeLearning(mk(MIXED)));
    const std = lines.find((l) => l.includes("standard"));
    const fast = lines.find((l) => l.includes("fast"));
    expect(std).toMatch(/80%/);
    expect(std).toMatch(/\b5\b/);
    expect(fast).toMatch(/50%/);
    expect(fast).toMatch(/\b2\b/);
    const text = lines.join("\n");
    expect(text.indexOf("full")).toBeLessThan(text.indexOf("standard"));
    expect(text.indexOf("standard")).toBeLessThan(text.indexOf("fast"));
  });

  test("AC-5: empty history gives templates [] and one no-data line", () => {
    const l = summarizeLearning([]);
    expect((l as unknown as { templates: unknown[] }).templates).toEqual([]);
    expect((learningJson(l) as { templates: unknown[] }).templates).toEqual([]);
    const lines = renderLearningLines(l).filter((x) => /template/i.test(x));
    expect(lines.length).toBe(1);
    expect(lines[0]?.toLowerCase()).toContain("no data");
    // only unfinished runs count as empty too
    const only = summarizeLearning(mk(["a:r"]));
    expect((only as unknown as { templates: unknown[] }).templates).toEqual([]);
  });
});
