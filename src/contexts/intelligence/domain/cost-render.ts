/** Pure F1 summaries and renderers for `shipwright cost`. */
import { byCodeUnit } from "../../../shared/kernel/order";
import {
  type ContextEfficiencyEvent,
  type CostOutcomeRecord,
  type CostRecord,
  type ModelPricingTable,
  parseBudgetNumber,
  type RawBudgetState,
} from "./cost";
import { type CostBudgetBar, renderCostBudgetBarLine } from "./cost-budget-bar";
import { costEntryStats, renderCostEntryStatsLines } from "./cost-entry-stats";
import { formatCount } from "./cost-format";
import { type CostTrend, renderCostTrendLine } from "./cost-trend";
import { type LearningSummary, learningJson, renderLearningLines } from "./learning-summary";

export interface CostSummary {
  readonly periodDays: number;
  readonly entries: readonly CostRecord[];
  readonly totalCostUsd: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly byStage: Readonly<Record<string, number>>;
  readonly byIssue: Readonly<Record<string, number>>;
  readonly byModel: Readonly<Record<string, number>>;
}

export interface ContextEfficiencySummary {
  readonly count: number;
  readonly avgBudgetUsedPct: number;
  readonly avgTrimRatioPct: number;
  readonly charsDiscarded: number;
}

export interface OutcomeEfficiencySummary {
  readonly totalPipelines: number;
  readonly successful: number;
  readonly failed: number;
  readonly totalCostUsd: number;
  readonly costPerSuccessUsd: number;
  readonly successRatePct: number;
}

export function summarizeCosts(
  entries: readonly CostRecord[],
  periodDays: number,
  nowEpochSec: number,
): CostSummary {
  const cutoff = nowEpochSec - periodDays * 86_400;
  const filtered = entries.filter((e) => e.tsEpoch >= cutoff);
  const byStage: Record<string, number> = {};
  const byIssue: Record<string, number> = {};
  const byModel: Record<string, number> = {};
  let totalCostUsd = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  for (const e of filtered) {
    totalCostUsd += e.costUsd;
    totalInputTokens += e.inputTokens;
    totalOutputTokens += e.outputTokens;
    byStage[e.stage] = Number(((byStage[e.stage] ?? 0) + e.costUsd).toFixed(4));
    if (e.issue) byIssue[e.issue] = Number(((byIssue[e.issue] ?? 0) + e.costUsd).toFixed(4));
    byModel[e.model] = Number(((byModel[e.model] ?? 0) + e.costUsd).toFixed(4));
  }

  return {
    periodDays,
    entries: filtered,
    totalCostUsd: Number(totalCostUsd.toFixed(4)),
    totalInputTokens,
    totalOutputTokens,
    byStage,
    byIssue,
    byModel,
  };
}

export function summarizeContextEfficiency(
  events: readonly ContextEfficiencyEvent[],
): ContextEfficiencySummary {
  if (events.length === 0) {
    return { count: 0, avgBudgetUsedPct: 0, avgTrimRatioPct: 0, charsDiscarded: 0 };
  }
  let sumUtil = 0;
  let sumTrim = 0;
  let discarded = 0;
  for (const e of events) {
    sumUtil += e.budgetUtilization;
    sumTrim += e.trimRatio;
    discarded += Math.max(0, e.rawPromptChars - e.trimmedPromptChars);
  }
  return {
    count: events.length,
    avgBudgetUsedPct: Number((sumUtil / events.length).toFixed(1)),
    avgTrimRatioPct: Number((sumTrim / events.length).toFixed(1)),
    charsDiscarded: discarded,
  };
}

export function summarizeOutcomes(
  outcomes: readonly CostOutcomeRecord[],
): OutcomeEfficiencySummary {
  const totalPipelines = outcomes.length;
  const successful = outcomes.filter((o) => o.success).length;
  const failed = totalPipelines - successful;
  const totalCostUsd = Number(outcomes.reduce((s, o) => s + o.costUsd, 0).toFixed(2));
  const costPerSuccessUsd = successful > 0 ? Number((totalCostUsd / successful).toFixed(2)) : 0;
  const successRatePct =
    totalPipelines > 0 ? Number(((successful / totalPipelines) * 100).toFixed(1)) : 0;
  return { totalPipelines, successful, failed, totalCostUsd, costPerSuccessUsd, successRatePct };
}

export function renderCostHelp(pricing: ModelPricingTable): string {
  return `shipwright cost — Token Usage & Cost Intelligence

USAGE
  shipwright cost <command> [options]

COMMANDS
  show                          Show cost summary for current period
  show --period 30              Last 30 days
  show --json                   JSON output
  show --by-stage               Breakdown by pipeline stage
  show --by-issue               Breakdown by issue
  budget set <amount>           Set daily budget (USD)
  budget show                   Show current budget/usage

PIPELINE INTEGRATION
  record <in> <out> <model> <stage> [issue]   Record token usage
  record-outcome <id> <cost> <success> <model> <tpl>  Record pipeline outcome
  calculate <in> <out> <model>                Calculate cost (no record)
  remaining-budget                            Remaining daily budget (USD or unlimited)
  check-budget [estimated_usd]                Check budget before starting (0=ok, 1=warn, 2=blocked, 3=bad estimate)

EFFICIENCY & PRICING
  efficiency [--json]                         Show cost/success efficiency metrics
  update-pricing [model] [in] [out]           Show or update model pricing
  Current: opus $${pricing.opus.inputPerM}/$${pricing.opus.outputPerM}, sonnet $${pricing.sonnet.inputPerM}/$${pricing.sonnet.outputPerM}, haiku $${pricing.haiku.inputPerM}/$${pricing.haiku.outputPerM}
`;
}

function renderContextEfficiencyLines(eff: ContextEfficiencySummary): string[] {
  if (eff.count === 0) return [];
  return [
    "",
    "  CONTEXT EFFICIENCY",
    `    Samples:          ${eff.count}`,
    `    Context window:   ${eff.avgBudgetUsedPct}% full on average`,
    `    Avg trim ratio:   ${eff.avgTrimRatioPct}%`,
    `    Chars discarded:  ${eff.charsDiscarded}`,
  ];
}

function groupEntries(
  entries: readonly CostRecord[],
  keyOf: (e: CostRecord) => string | undefined,
): Array<{ key: string; cost: number; count: number }> {
  const map = new Map<string, { cost: number; count: number }>();
  for (const e of entries) {
    const key = keyOf(e);
    if (!key) continue;
    const prev = map.get(key) ?? { cost: 0, count: 0 };
    map.set(key, { cost: Number((prev.cost + e.costUsd).toFixed(4)), count: prev.count + 1 });
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, v]) => ({ key, ...v }));
}

function renderCostJson(
  summary: CostSummary,
  ctxEff: ContextEfficiencySummary,
  learning: LearningSummary,
  trend: CostTrend,
  budget: CostBudgetBar,
): string {
  const count = summary.entries.length;
  const stats = costEntryStats(summary.entries, summary.totalCostUsd);
  return `${JSON.stringify(
    {
      period: `${summary.periodDays}d`,
      total_cost_usd: summary.totalCostUsd,
      avg_cost_usd: stats.avgCostUsd,
      max_cost_usd: stats.maxCostUsd,
      total_input_tokens: summary.totalInputTokens,
      total_output_tokens: summary.totalOutputTokens,
      entries: count,
      trend,
      daily_budget: { limit_usd: budget.limitUsd, spent_usd: budget.spentUsd, pct: budget.pct },
      by_stage: groupEntries(summary.entries, (e) => e.stage).map((x) => ({
        stage: x.key,
        cost: x.cost,
        count: x.count,
      })),
      by_issue: groupEntries(summary.entries, (e) => e.issue || undefined).map((x) => ({
        issue: x.key,
        cost: x.cost,
        count: x.count,
      })),
      by_model: summary.byModel,
      context_efficiency: ctxEff,
      learning: learningJson(learning),
    },
    null,
    2,
  )}\n`;
}

function renderBreakdown(title: string, map: Record<string, number>, prefix = ""): string[] {
  const lines = ["", `  ${title}`];
  for (const [k, v] of Object.entries(map).sort(([a], [b]) => byCodeUnit(a, b))) {
    lines.push(`    ${prefix}${k.padEnd(18 - prefix.length)} $${v.toFixed(2)}`);
  }
  return lines;
}

export function renderCostDashboard(
  summary: CostSummary,
  ctxEff: ContextEfficiencySummary,
  options: { readonly json: boolean; readonly byStage: boolean; readonly byIssue: boolean },
  learning: LearningSummary,
  trend: CostTrend,
  budget: CostBudgetBar,
): string {
  if (options.json) return renderCostJson(summary, ctxEff, learning, trend, budget);
  const statsLines = [
    ...renderCostEntryStatsLines(costEntryStats(summary.entries, summary.totalCostUsd)),
    renderCostBudgetBarLine(budget),
  ];
  if (summary.entries.length === 0) {
    const body = [
      `⚠ No cost entries in the last ${summary.periodDays} day(s).`,
      ...statsLines,
      ...renderContextEfficiencyLines(ctxEff),
      ...renderLearningLines(learning),
    ].join("\n");
    return `${body}\n`;
  }
  const lines = [
    "",
    `  Shipwright Cost Intelligence (Last ${summary.periodDays} days)`,
    "  ══════════════════════════════════════════",
    "  SPENDING",
    `    Total spend:    $${summary.totalCostUsd.toFixed(2)}`,
    ...statsLines,
    renderCostTrendLine(trend),
    `    Entries:        ${summary.entries.length}`,
    "  TOKENS",
    `    Input tokens:   ${formatCount(summary.totalInputTokens)}`,
    `    Output tokens:  ${formatCount(summary.totalOutputTokens)}`,
  ];
  if (options.byStage) lines.push(...renderBreakdown("BY STAGE", summary.byStage));
  if (options.byIssue) lines.push(...renderBreakdown("BY ISSUE", summary.byIssue, "#"));
  lines.push(...renderContextEfficiencyLines(ctxEff), ...renderLearningLines(learning), "");
  return `${lines.join("\n")}\n`;
}

export function renderBudgetShow(budget: RawBudgetState, todaySpentUsd: number): string {
  const limit = parseBudgetNumber(budget.rawDailyBudget);
  const lines = ["", "  Daily Budget"];
  if (budget.enabled && limit !== null) {
    lines.push(`    Limit:    $${limit.toFixed(2)} per day`);
    lines.push("    Status:   enabled");
    lines.push(`    Today:    $${todaySpentUsd.toFixed(2)} / $${limit.toFixed(2)}`);
  } else {
    lines.push("    Status:   not configured");
    lines.push("    Set with: shipwright cost budget set <amount>");
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function renderPricingTable(pricing: ModelPricingTable, isCustom: boolean): string {
  return [
    "",
    "  Model Pricing (per 1M tokens)",
    "",
    "    Model        Input        Output",
    "    ─────        ─────        ──────",
    `    opus         $${String(pricing.opus.inputPerM).padEnd(11)} $${pricing.opus.outputPerM}`,
    `    sonnet       $${String(pricing.sonnet.inputPerM).padEnd(11)} $${pricing.sonnet.outputPerM}`,
    `    haiku        $${String(pricing.haiku.inputPerM).padEnd(11)} $${pricing.haiku.outputPerM}`,
    "",
    isCustom
      ? "    Using custom pricing from config"
      : "    Using default pricing (no config file)",
    "",
  ].join("\n");
}
