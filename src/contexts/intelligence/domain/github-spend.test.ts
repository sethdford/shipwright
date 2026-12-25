import { describe, expect, test } from "bun:test";
import type { RunEvent } from "../../../shared/kernel/run-history";
import type { CostRecord } from "./cost";
import { githubRunCosts } from "./github-spend";

const run = (more: Partial<RunEvent> = {}): RunEvent => ({
  type: "pipeline.completed",
  ts: "2026-12-25T11:49:38Z",
  ts_epoch: 10_000,
  duration_s: 1_000,
  issue: 7,
  cost_usd: 2.5,
  gh_run_id: "51",
  ...more,
});

const row = (tsEpoch: number, issue = "7"): CostRecord => ({
  inputTokens: 1,
  outputTokens: 1,
  model: "opus",
  stage: "pipeline",
  issue,
  costUsd: 2.5,
  costSource: "reported",
  ts: "",
  tsEpoch,
});

describe("githubRunCosts", () => {
  test("a finished and a waiting run on GitHub each give one row", () => {
    const events = [
      run({ input_tokens: 900, output_tokens: 40 }),
      run({ type: "pipeline.waiting", issue: 8, cost_usd: 4, gh_run_id: "52" }),
    ];
    const rows = githubRunCosts(events, []);
    expect(rows.map((r) => [r.issue, r.costUsd, r.stage, r.model, r.tsEpoch])).toEqual([
      ["7", 2.5, "pipeline", "unknown", 10_000],
      ["8", 4, "pipeline", "unknown", 10_000],
    ]);
    expect(rows.map((r) => [r.inputTokens, r.outputTokens])).toEqual([
      [900, 40],
      [0, 0],
    ]);
  });

  test("a run on this computer, a run without a cost and other events give none", () => {
    const events = [
      run({ gh_run_id: undefined }),
      run({ cost_usd: undefined }),
      run({ cost_usd: 0 }),
      run({ type: "cost.record" }),
    ];
    expect(githubRunCosts(events, [])).toEqual([]);
  });

  test.each([
    ["at its start", row(9_000), 0],
    ["at its end", row(10_000), 0],
    ["before it", row(8_999), 1],
    ["after it", row(10_001), 1],
    ["for another issue", row(9_500, "8"), 1],
  ])("a ledger row %s decides whether the run is already counted", (_when, ledger, rows) => {
    expect(githubRunCosts([run()], [ledger])).toHaveLength(rows);
  });
});
