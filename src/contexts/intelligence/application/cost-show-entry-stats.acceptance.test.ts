import { describe, expect, test } from "bun:test";
import type { CostStore } from "../ports";
import { runCost } from "./cost";

const NOW = new Date("2026-06-10T12:00:00Z");
const nowEpoch = Math.floor(NOW.getTime() / 1000);

function storeWith(costs: number[]): CostStore {
  const entries = costs.map((costUsd, i) => ({
    inputTokens: 100,
    outputTokens: 50,
    model: "sonnet",
    stage: "build",
    issue: String(i + 1),
    costUsd,
    costSource: "reported",
    ts: "2026-06-10T11:00:00Z",
    tsEpoch: nowEpoch - 3600,
  }));
  return {
    readCostEntries: async () => entries,
    readContextEfficiencyEvents: async () => [],
    readRunHistory: async () => [],
    now: () => NOW,
  } as unknown as CostStore;
}

const lineWith = (text: string, re: RegExp) => text.split("\n").find((l) => re.test(l)) ?? "";

describe("cost show per-entry stats", () => {
  test.each([[[1, 2.5, 6]], [[2, 4]], [[0.1, 0.4]]])(
    "AC-1/AC-2: text avg and highest equal --json for %p",
    async (costs) => {
      const store = storeWith(costs);
      const json = JSON.parse((await runCost(["show", "--json"], store)).stdout);
      const text = (await runCost(["show"], store)).stdout;
      const avg = lineWith(text, /avg|average/i);
      const max = lineWith(text, /highest|max/i);
      expect(avg).toContain(`$${json.avg_cost_usd.toFixed(2)}`);
      expect(max).toContain(`$${json.max_cost_usd.toFixed(2)}`);
    },
  );

  test("AC-3: empty period exits 0 and shows $0.00", async () => {
    const out = await runCost(["show"], storeWith([]));
    expect(out.exitCode).toBe(0);
    expect(lineWith(out.stdout, /avg|average/i)).toContain("$0.00");
    expect(lineWith(out.stdout, /highest|max/i)).toContain("$0.00");
  });
});
