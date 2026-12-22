import { describe, expect, test } from "bun:test";
import { toRunEvents } from "../../../shared/kernel/run-history";
import { summarizeRuns } from "../../../shared/kernel/run-summary";
import { captureIO } from "../../../testing/cli-harness";
import { FOUR_RUNS, storyRows } from "../../../testing/run-story";
import { type OutcomeRecord, outcomesOfRuns } from "../domain/optimize";
import { type OptimizeStore, runOptimize } from "./optimize";

const NOW = "2026-12-22T15:00:00.000Z";
const STATE = [
  "issue: #12",
  "template: fast",
  "status: completed",
  "iterations: 3",
  "cost: $1.25",
  "complexity: 7",
  "stages:",
  "  build: complete",
].join("\n");

function world(outcomes: OutcomeRecord[] = [], events: Record<string, unknown>[] = []) {
  const saved: Parameters<OptimizeStore["saveOptimizationTexts"]>[0][] = [];
  const store: OptimizeStore = {
    readText: async (path) => (path === "state.md" ? STATE : null),
    readOutcomes: async () => outcomes,
    appendOutcome: async (record) => void outcomes.push(record),
    readEvents: async () => events,
    saveOptimizationTexts: async (files) => void saved.push(files),
    nowIso: () => NOW,
  };
  return { outcomes, saved, store };
}

async function run(args: string[], store: OptimizeStore) {
  const io = captureIO();
  const code = await runOptimize(args, store, io);
  return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
}

const finished = () => outcomesOfRuns(summarizeRuns(toRunEvents(storyRows(FOUR_RUNS))), []);

describe("optimize", () => {
  test("learns only from runs that ended, and once from each issue", () => {
    const outcomes = finished();
    expect(outcomes.map((o) => [o.issue, o.result])).toEqual([
      ["1", "success"],
      ["2", "failure"],
    ]);
    const recorded = outcomes.slice(0, 1);
    const runs = summarizeRuns(toRunEvents(storyRows(FOUR_RUNS)));
    expect(outcomesOfRuns(runs, recorded).map((o) => o.issue)).toEqual(["2"]);
  });

  test("analyze-outcome records what a state file says", async () => {
    const { outcomes, store } = world();
    expect((await run(["analyze-outcome", "state.md"], store)).code).toBe(0);
    expect(outcomes).toMatchObject([
      { ts: NOW, issue: "12", template: "fast", result: "success", iterations: 3, cost: 1.25 },
    ]);
    expect(outcomes[0]?.stages).toEqual(["build:complete"]);
  });

  test("analyze-outcome records nothing without a readable file", async () => {
    const { outcomes, store } = world();
    expect(await run(["analyze-outcome"], store)).toMatchObject({
      code: 1,
      err: "Error: state file path required",
    });
    const missing = await run(["analyze-outcome", "none.md"], store);
    expect(missing).toMatchObject({ code: 1, err: "Error: state file not found: none.md" });
    expect(outcomes).toEqual([]);
  });

  test("tune saves the weights, the iteration model and the report it prints", async () => {
    const scored = finished().map((o, i) => ({ ...o, iterations: 1 + i, complexity: 5 }));
    const { saved, store } = world(scored);
    const { code, out } = await run(["tune"], store);
    expect(code).toBe(0);
    expect(out).toContain("2 (1 succeeded, 50% pass rate)");
    expect(saved).toHaveLength(1);
    expect(saved[0]?.lastReportText).toBe(out);
    expect(JSON.parse(saved[0]?.iterationModelJson ?? "")).toMatchObject({ complexity_5: 1.5 });
    expect(JSON.parse(saved[0]?.templateWeightsJson ?? "").weights).toEqual({
      autonomous: { weight: 1, success_rate: 0.5, runs: 2 },
    });
  });

  test("a run that nobody scored does not teach a complexity", async () => {
    const { saved, store } = world([...finished()]);
    await run(["tune"], store);
    expect(JSON.parse(saved[0]?.iterationModelJson ?? "")).toEqual({ updated_at: NOW });
  });

  test("report prints and saves nothing", async () => {
    const { saved, store } = world([...finished()]);
    const { code, out } = await run(["report"], store);
    expect(code).toBe(0);
    expect(out).toContain("template=autonomous: weight=1, success=50% (n=2)");
    expect(saved).toEqual([]);
  });

  test.each([
    [{ utilization_pct: 90, trim_ratio: 5 }, "high_utilization"],
    [{ utilization_pct: 50, trim_ratio: 40 }, "high_trim"],
    [{ utilization_pct: 50, trim_ratio: 5 }, "healthy"],
    [{ type: "other" }, "no_data"],
  ])("context-efficiency reads %o as %s", async (event, status) => {
    const { out } = await run(["context-efficiency"], world([], [event]).store);
    expect(JSON.parse(out).status).toBe(status);
  });

  test("quality-index looks at the last ten runs, and has no score without any", async () => {
    const [good, bad] = finished();
    if (!good || !bad) throw new Error("the story has a good and a bad run");
    const many = [bad, bad, ...Array.from({ length: 9 }, () => good), bad];
    expect((await run(["quality-index"], world(many).store)).out).toBe(
      "Quality Index: 90% (last 10 runs)",
    );
    expect(await run(["quality-index"], world().store)).toMatchObject({
      code: 1,
      out: "Quality Index: no data (no runs recorded)",
    });
  });

  test("help is the default, and an unknown command is an error", async () => {
    const { store } = world();
    expect((await run([], store)).out).toContain("shipwright optimize <command>");
    expect(await run(["nope"], store)).toMatchObject({ code: 1, err: "Unknown command: nope" });
  });
});
