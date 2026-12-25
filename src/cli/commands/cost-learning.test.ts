import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SqliteDurability } from "../../adapters/durability/sqlite";
import { DurabilityCostStore } from "../../adapters/state/durability-cost-store";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { costCommand } from "./cost";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

function seed(home: string, lines: object[]): void {
  mkdirSync(join(home, ".shipwright"), { recursive: true });
  writeFileSync(
    join(home, ".shipwright", "events.jsonl"),
    `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
  );
}

async function show(args: string[]): Promise<{ code: number; out: string }> {
  const e = env as TestEnv;
  using db = SqliteDurability.open(join(e.stateDir, "durability.db"));
  const store = new DurabilityCostStore(db, e.home, () => new Date("2026-12-17T03:00:00Z"));
  const io = captureIO();
  const code = await costCommand.run(
    args,
    commandContext(io, undefined, {}, undefined, { cost: store }),
  );
  return { code, out: io.outLines.join("\n") };
}

describe("cost show learning section", () => {
  test("AC-6: text output shows LEARNING with arrow, run count and first date", async () => {
    env = createTestEnv();
    seed(env.home, [
      { type: "pipeline.started", ts: "2026-03-01T10:00:00Z", run_id: "a", issue: 1 },
      { type: "pipeline.completed", ts: "2026-03-01T11:00:00Z", run_id: "a", issue: 1 },
      { type: "pipeline.started", ts: "2026-03-02T10:00:00Z", run_id: "b", issue: 2 },
      { type: "pipeline_failed", ts: "2026-03-02T11:00:00Z", run_id: "b", issue: 2 },
      { type: "pipeline.started", ts: "2026-03-03T10:00:00Z", run_id: "c", issue: 3 },
      { type: "pipeline.completed", ts: "2026-03-03T11:00:00Z", run_id: "c", issue: 3 },
    ]);
    const { code, out } = await show(["show"]);
    expect(code).toBe(0);
    expect(out).toContain("LEARNING");
    expect(out).toContain("↑");
    expect(out).toContain("3");
    expect(out).toContain("2026-03-01");
  });

  test("AC-7: --json has a learning object with the same numbers", async () => {
    env = createTestEnv();
    seed(env.home, [
      { type: "pipeline.started", ts: "2026-03-05T10:00:00Z", run_id: "a", issue: 1 },
      { type: "pipeline.completed", ts: "2026-03-05T11:00:00Z", run_id: "a", issue: 1 },
      { type: "pipeline.started", ts: "2026-03-06T10:00:00Z", run_id: "b", issue: 2 },
      { type: "pipeline_failed", ts: "2026-03-06T11:00:00Z", run_id: "b", issue: 2 },
    ]);
    const { code, out } = await show(["show", "--json"]);
    expect(code).toBe(0);
    const j = JSON.parse(out);
    expect(j.learning.finished_runs).toBe(2);
    expect(j.learning.first_run_date).toBe("2026-03-05");
    expect(j.learning.trend.runs).toEqual(["success", "failure"]);
    expect(j.learning.trend.arrow).toBe("↓");
  });

  test("AC-8: no run history gives no-data lines and null JSON values", async () => {
    env = createTestEnv();
    const text = await show(["show"]);
    expect(text.code).toBe(0);
    expect(text.out).toContain("LEARNING");
    expect(text.out.toLowerCase()).toContain("no ");

    const json = await show(["show", "--json"]);
    expect(json.code).toBe(0);
    const j = JSON.parse(json.out);
    expect(j.learning.finished_runs).toBe(0);
    expect(j.learning.first_run_date).toBeNull();
    expect(j.learning.trend.arrow).toBeNull();
  });
});

test("cost show counts the runs on GitHub, whose ledger is gone with the runner", async () => {
  env = createTestEnv();
  const run = { ts: "2026-12-16T10:00:00Z", duration_s: 600, gh_run_id: "51" };
  seed(env.home, [
    { ...run, type: "pipeline.completed", issue: 1, result: "success", cost_usd: 2.5 },
    { ...run, type: "pipeline.waiting", issue: 2, cost_usd: 4 },
    { ...run, type: "pipeline.completed", issue: 3, cost_usd: 9, ts: "2026-11-01T10:00:00Z" },
  ]);
  const { out } = await show(["show", "--json"]);
  const j = JSON.parse(out);
  expect([j.total_cost_usd, j.entries]).toEqual([6.5, 2]);
  expect(j.by_issue.map((i: { issue: string }) => i.issue)).toEqual(["1", "2"]);
  const budget = await show(["budget", "show"]);
  expect(budget.out).toContain("not configured");
  const early = { ...run, type: "pipeline.completed", issue: 4, ts: "2026-12-17T01:00:00Z" };
  seed(env.home, [{ ...early, cost_usd: 6 }]);
  writeFileSync(
    join(env.home, ".shipwright", "budget.json"),
    JSON.stringify({ enabled: true, daily_budget_usd: 5 }),
  );
  expect((await show(["budget", "show"])).out).toContain("$6.00 / $5.00");
  expect((await show(["check-budget"])).code).toBe(2);
});
