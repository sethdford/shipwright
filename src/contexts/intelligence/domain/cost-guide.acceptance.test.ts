import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { CostRecord } from "./cost";
import { costBudgetBar } from "./cost-budget-bar";
import { formatCount } from "./cost-format";
import { type CostSummary, renderCostDashboard } from "./cost-render";
import { summarizeLearning } from "./learning-summary";

const GUIDE = "website/src/content/docs/guides/cost.mdx";
const eff = { count: 0, avgBudgetUsedPct: 0, avgTrimRatioPct: 0, charsDiscarded: 0 };
const trend = { direction: "decreasing", pct: -15 } as never;
const summary = (inTok: number, outTok: number): CostSummary => ({
  periodDays: 7,
  entries: Array.from({ length: 12 }, (_, i) => ({ costUsd: 1 + i * 0.5 }) as CostRecord),
  totalCostUsd: 42.18,
  totalInputTokens: inTok,
  totalOutputTokens: outTok,
  byStage: {},
  byIssue: {},
  byModel: {},
});
const render = (s: CostSummary, json = false) =>
  renderCostDashboard(
    s,
    eff,
    { json, byStage: false, byIssue: false },
    summarizeLearning([]),
    trend,
    costBudgetBar({ enabled: true, rawDailyBudget: "50" }, 31.05),
  );
// Numbers and bar fill differ between the guide's example and the fixture; the layout must not.
const shape = (lines: string[]) =>
  lines.map((l) =>
    l
      .replace(/\d[\d,.]*/g, "#")
      .replace(/[█░]+/g, "B")
      .trimEnd(),
  );
const upToOutput = (text: string) => {
  const lines = text.split("\n");
  return lines.slice(0, lines.findIndex((l) => l.includes("Output tokens")) + 1);
};

describe("cost token separators and guide", () => {
  test.each([
    [0, "0"],
    [999, "999"],
    [1000, "1,000"],
    [1234567, "1,234,567"],
    [1000000, "1,000,000"],
  ])("AC-1: formatCount(%p) is %p", (n, text) => {
    expect(formatCount(n)).toBe(text);
  });

  test("AC-1: text output groups digits, --json stays numeric", () => {
    const text = render(summary(1234567, 999));
    expect(text).toContain("Input tokens:   1,234,567");
    expect(text).toContain("Output tokens:  999");
    const json = JSON.parse(render(summary(1234567, 2000000), true));
    expect(json.total_input_tokens).toBe(1234567);
    expect(json.total_output_tokens).toBe(2000000);
  });

  test("AC-2/AC-3: guide example has the real layout and separators", () => {
    const mdx = readFileSync(GUIDE, "utf8");
    const section = mdx.slice(mdx.indexOf("## Cost Dashboard"));
    const block = /```[^\n]*\n([\s\S]*?)```/.exec(section)?.[1] ?? "";
    const guide = upToOutput(block.replace(/^\n+|\n+$/g, ""));
    const real = upToOutput(render(summary(1240000, 380000)).replace(/^\n+/, ""));
    expect(shape(guide)).toEqual(shape(real));
    expect(block).toMatch(/Input tokens:\s+\d{1,3}(,\d{3})+/);
  });
});
