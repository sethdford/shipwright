import { existsSync, readFileSync } from "node:fs";
import type { FactoryFeed } from "./factory-feed.js";
import { type IssueRef, issueNumber, parseIssueRef } from "./issue-ref.js";

export interface CostSummary {
  total_spent: number;
  today_spent: number;
  daily_budget: number;
  pct_used: number;
}

export interface CostEventLike {
  type: string;
  issue?: IssueRef;
  cost_usd?: number;
  ts_epoch?: number;
}

interface CostFileEntry {
  cost_usd?: number;
  ts_epoch?: number;
  issue?: IssueRef;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function readCostEntries(costsFile: string): CostFileEntry[] {
  if (!existsSync(costsFile)) return [];
  try {
    const data = JSON.parse(readFileSync(costsFile, "utf-8"));
    return Array.isArray(data?.entries) ? (data.entries as CostFileEntry[]) : [];
  } catch {
    return [];
  }
}

function readDailyBudget(budgetFile: string): number {
  if (!existsSync(budgetFile)) return 0;
  try {
    const data = JSON.parse(readFileSync(budgetFile, "utf-8"));
    return Number(data?.daily_budget_usd) || 0;
  } catch {
    return 0;
  }
}

function sumCostRecords(
  records: Array<{ cost_usd?: number; ts_epoch?: number }>,
  cutoff: number,
): { todaySpent: number; totalSpent: number } {
  let todaySpent = 0;
  let totalSpent = 0;
  for (const e of records) {
    const usd = Number(e.cost_usd) || 0;
    totalSpent += usd;
    if ((Number(e.ts_epoch) || 0) >= cutoff) todaySpent += usd;
  }
  return { todaySpent, totalSpent };
}

function summaryOf(costs: FactoryFeed["costs"], dailyBudget: number): CostSummary {
  return {
    total_spent: round2(costs.total_usd),
    today_spent: round2(costs.today_usd),
    daily_budget: dailyBudget,
    pct_used: dailyBudget > 0 ? round2((costs.today_usd / dailyBudget) * 100) : 0,
  };
}

export interface CostSources {
  costsFile: string;
  budgetFile: string;
  dbToday?: { total: number; count: number } | null;
  dbTotal?: number | null;
  dbDailyBudget?: number | null;
  events?: CostEventLike[];
  feed?: FactoryFeed | null;
}

export function buildCostSummary(opts: CostSources): CostSummary {
  const told = opts.feed;
  if (told && (told.costs.total_usd > 0 || told.daily_budget_usd !== null)) {
    return summaryOf(told.costs, told.daily_budget_usd ?? readDailyBudget(opts.budgetFile));
  }
  return olderCostSummary(opts);
}

/** From the database and files of an older version. */
function olderCostSummary(opts: CostSources): CostSummary {
  if (opts.dbToday && (opts.dbToday.count > 0 || opts.dbToday.total > 0)) {
    const todaySpent = round2(opts.dbToday.total);
    const totalSpent = round2(Math.max(todaySpent, Number(opts.dbTotal) || 0));
    const dailyBudget = Number(opts.dbDailyBudget) || 0;
    return {
      total_spent: totalSpent,
      today_spent: todaySpent,
      daily_budget: dailyBudget,
      pct_used: dailyBudget > 0 ? round2((todaySpent / dailyBudget) * 100) : 0,
    };
  }
  const todayMidnight = new Date();
  todayMidnight.setUTCHours(0, 0, 0, 0);
  const cutoff = Math.floor(todayMidnight.getTime() / 1000);
  const entries = readCostEntries(opts.costsFile);
  const records =
    entries.length > 0
      ? entries
      : (opts.events || []).filter(
          (e) => e.type === "pipeline.cost" || e.type === "cost.record",
        );
  const { todaySpent, totalSpent } = sumCostRecords(records, cutoff);
  const dailyBudget = readDailyBudget(opts.budgetFile);
  const roundedToday = round2(todaySpent);
  return {
    total_spent: round2(totalSpent),
    today_spent: roundedToday,
    daily_budget: dailyBudget,
    pct_used: dailyBudget > 0 ? round2((roundedToday / dailyBudget) * 100) : 0,
  };
}

export function sumIssueCosts(
  events: CostEventLike[],
  costsFile: string,
  feed?: FactoryFeed | null,
): Record<IssueRef, number> {
  const fromCostEvents: Record<IssueRef, number> = {};
  const fromStages: Record<IssueRef, number> = {};
  for (const e of events) {
    if (!e.issue || issueNumber(e.issue) <= 0) continue;
    const usd = Number(e.cost_usd) || 0;
    if (usd <= 0) continue;
    if (e.type === "pipeline.cost" || e.type === "cost.record") {
      fromCostEvents[e.issue] = round2((fromCostEvents[e.issue] || 0) + usd);
    } else if (e.type === "stage.completed") {
      fromStages[e.issue] = round2((fromStages[e.issue] || 0) + usd);
    }
  }
  const fromFile: Record<IssueRef, number> = {};
  for (const e of readCostEntries(costsFile)) {
    const issue = parseIssueRef(e.issue);
    if (!issue) continue;
    fromFile[issue] = round2((fromFile[issue] || 0) + (Number(e.cost_usd) || 0));
  }
  // The feed counts every event, also those before the newest that it lists.
  return { ...fromStages, ...fromCostEvents, ...fromFile, ...feed?.costs.by_issue };
}
