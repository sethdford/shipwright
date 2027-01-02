/** Pure F2 application use case for `shipwright cost`. */
import type { RunEvent } from "../../../shared/kernel/run-history";
import { summarizeRuns } from "../../../shared/kernel/run-summary";
import {
  type CostCommandRequest,
  type CostRecord,
  calculateTokenCost,
  evaluateDailyBudget,
  parseBudgetNumber,
  parseCostArgs,
} from "../domain/cost";
import { costBudgetBar } from "../domain/cost-budget-bar";
import {
  renderBudgetShow,
  renderCostDashboard,
  renderCostHelp,
  renderPricingTable,
  summarizeContextEfficiency,
  summarizeCosts,
  summarizeOutcomes,
} from "../domain/cost-render";
import { costTrend } from "../domain/cost-trend";
import { githubRunCosts } from "../domain/github-spend";
import { summarizeLearning } from "../domain/learning-summary";
import { knownModelTier, resolveModelTier } from "../domain/model-pricing";
import type { CostStore } from "../ports";

export interface CostRunOutcome {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function utcDayStartEpoch(now: Date): number {
  return Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000);
}

/** The ledger's rows, and what the runs on GitHub reported. */
async function allCosts(store: CostStore, history: readonly RunEvent[]) {
  const ledger = await store.readCostEntries();
  return [...ledger, ...githubRunCosts(history, ledger)];
}

async function todaySpend(store: CostStore): Promise<number> {
  const cutoff = utcDayStartEpoch(store.now());
  const entries = await allCosts(store, await store.readRunHistory());
  return Number(
    entries
      .filter((e) => e.tsEpoch >= cutoff)
      .reduce((sum, e) => sum + e.costUsd, 0)
      .toFixed(4),
  );
}

async function handleCheckOrRemaining(
  req: Extract<CostCommandRequest, { kind: "check-budget" | "remaining-budget" }>,
  store: CostStore,
): Promise<CostRunOutcome> {
  if (req.kind === "check-budget" && Number.isNaN(req.estimatedUsd)) {
    // Not 1, which means "warn" here: a caller must not go on after a refused estimate (ADR-0007).
    const stderr = `✗ Invalid estimate: '${req.raw}' (must be a number of US dollars, 0 or more)\n`;
    return { exitCode: 3, stdout: "", stderr };
  }
  const budget = await store.readBudget();
  const spent = await todaySpend(store);
  if (req.kind === "remaining-budget") {
    const limit = parseBudgetNumber(budget.rawDailyBudget);
    if (!budget.enabled || limit === null || limit === 0) {
      return { exitCode: 0, stdout: "unlimited\n", stderr: "" };
    }
    return { exitCode: 0, stdout: `${(limit - spent).toFixed(2)}\n`, stderr: "" };
  }
  const verdict = evaluateDailyBudget(budget, spent, req.estimatedUsd);
  if (verdict.code === 2) return { exitCode: 2, stdout: "", stderr: `✗ ${verdict.message}\n` };
  if (verdict.code === 1) {
    return {
      exitCode: 1,
      stdout: `⚠ Budget warning: ${verdict.pctUsed}% used ($${verdict.todaySpent.toFixed(2)} / $${verdict.limit.toFixed(2)})\n`,
      stderr: "",
    };
  }
  return { exitCode: 0, stdout: "", stderr: "" };
}

/** Says which price `record` borrowed for a model that has none; empty for a known model. */
function recordPriceWarning(model: string): string {
  if (knownModelTier(model)) return "";
  return `⚠ Model '${model}' has no price of its own: used the price of ${resolveModelTier(model)}\n`;
}

async function handleRecord(
  req: Extract<CostCommandRequest, { kind: "record" }>,
  store: CostStore,
): Promise<CostRunOutcome> {
  const { pricing } = await store.readPricing();
  const now = store.now();
  const costUsd =
    req.reportedUsd !== undefined
      ? req.reportedUsd
      : calculateTokenCost(req.inputTokens, req.outputTokens, req.model, pricing);
  const entry: CostRecord = {
    inputTokens: req.inputTokens,
    outputTokens: req.outputTokens,
    model: req.model,
    stage: req.stage,
    issue: req.issue,
    costUsd,
    costSource: req.reportedUsd !== undefined ? "reported" : "estimated",
    ts: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    tsEpoch: Math.floor(now.getTime() / 1000),
    ...(req.pr !== undefined ? { pr: req.pr } : {}),
    ...(req.pipelineId ? { pipelineId: req.pipelineId } : {}),
    ...(req.repo ? { repo: req.repo } : {}),
  };
  await store.appendCostEntry(entry);
  // A reported cost borrows no price, so there is nothing to warn about.
  const stderr = req.reportedUsd === undefined ? recordPriceWarning(req.model) : "";
  return { exitCode: 0, stdout: "", stderr };
}

async function handleShow(
  req: Extract<CostCommandRequest, { kind: "show" }>,
  store: CostStore,
): Promise<CostRunOutcome> {
  const [ctxEvents, history, rawBudget, spentToday] = await Promise.all([
    store.readContextEfficiencyEvents(),
    store.readRunHistory(),
    // A budget that cannot be read shows as no budget instead of failing the dashboard.
    (async () => store.readBudget())().catch(() => ({ enabled: false, rawDailyBudget: null })),
    todaySpend(store),
  ]);
  const entries = await allCosts(store, history);
  const nowMs = store.now().getTime();
  const nowSec = Math.floor(nowMs / 1000);
  const summary = summarizeCosts(entries, req.periodDays, nowSec);
  const trend = costTrend(entries, req.periodDays, nowSec);
  const eff = summarizeContextEfficiency(ctxEvents);
  const learning = summarizeLearning(summarizeRuns(history), entries, nowMs);
  const budget = costBudgetBar(rawBudget, spentToday);
  return {
    exitCode: 0,
    stdout: renderCostDashboard(summary, eff, req, learning, trend, budget),
    stderr: "",
  };
}

async function handleRecordOutcome(
  req: Extract<CostCommandRequest, { kind: "record-outcome" }>,
  store: CostStore,
): Promise<CostRunOutcome> {
  const now = store.now();
  await store.appendOutcome({
    pipelineId: req.pipelineId,
    costUsd: req.costUsd,
    success: req.success,
    model: req.model,
    template: req.template,
    ts: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    tsEpoch: Math.floor(now.getTime() / 1000),
  });
  return { exitCode: 0, stdout: "", stderr: "" };
}

async function handleEfficiencyAndPricing(
  req: Extract<CostCommandRequest, { kind: "efficiency" | "update-pricing" }>,
  store: CostStore,
): Promise<CostRunOutcome> {
  if (req.kind === "efficiency") {
    const summary = summarizeOutcomes(await store.readOutcomes());
    const out = req.json
      ? `${JSON.stringify(summary, null, 2)}\n`
      : `  Pipelines: ${summary.totalPipelines} (${summary.successful} succeeded, ${summary.failed} failed)\n  Total cost: $${summary.totalCostUsd.toFixed(2)} · Cost/success: $${summary.costPerSuccessUsd.toFixed(2)}\n`;
    return { exitCode: 0, stdout: out, stderr: "" };
  }
  if (!req.model) {
    const { pricing, isCustom } = await store.readPricing();
    return { exitCode: 0, stdout: `${renderPricingTable(pricing, isCustom)}\n`, stderr: "" };
  }
  await store.writePricing(req.model, req.inputPerM as number, req.outputPerM as number);
  return {
    exitCode: 0,
    stdout: `✓ Pricing updated: ${req.model} → $${req.inputPerM}/$${req.outputPerM} per 1M tokens (in/out)\n`,
    stderr: "",
  };
}

async function dispatchCost(req: CostCommandRequest, store: CostStore): Promise<CostRunOutcome> {
  if (req.kind === "show") return handleShow(req, store);
  if (req.kind === "budget-set") {
    await store.writeBudget(req.amountUsd);
    return {
      exitCode: 0,
      stdout: `✓ Daily budget set to $${req.amountUsd.toFixed(2)}\n`,
      stderr: "",
    };
  }
  if (req.kind === "budget-show") {
    const [budget, spent] = await Promise.all([store.readBudget(), todaySpend(store)]);
    return { exitCode: 0, stdout: renderBudgetShow(budget, spent), stderr: "" };
  }
  if (req.kind === "record") return handleRecord(req, store);
  if (req.kind === "record-outcome") return handleRecordOutcome(req, store);
  if (req.kind === "calculate") {
    const { pricing } = await store.readPricing();
    const usd = calculateTokenCost(req.inputTokens, req.outputTokens, req.model, pricing);
    const stderr = knownModelTier(req.model)
      ? ""
      : `⚠ Unknown model '${req.model}': used the price of ${resolveModelTier(req.model)}\n`;
    return { exitCode: 0, stdout: `${usd.toFixed(4)}\n`, stderr };
  }
  if (req.kind === "check-budget" || req.kind === "remaining-budget") {
    return handleCheckOrRemaining(req, store);
  }
  if (req.kind === "efficiency" || req.kind === "update-pricing") {
    return handleEfficiencyAndPricing(req, store);
  }
  const { pricing } = await store.readPricing();
  return { exitCode: 0, stdout: renderCostHelp(pricing), stderr: "" };
}

/** Runs `shipwright cost` against an injected `CostStore` port. */
export async function runCost(argv: readonly string[], store: CostStore): Promise<CostRunOutcome> {
  const parsed = parseCostArgs(argv);
  if (!parsed.ok) {
    const { pricing } = await store.readPricing();
    return { exitCode: 1, stdout: renderCostHelp(pricing), stderr: `✗ ${parsed.error}\n` };
  }
  if (parsed.value.kind === "help") {
    const { pricing } = await store.readPricing();
    return { exitCode: 0, stdout: renderCostHelp(pricing), stderr: "" };
  }
  return dispatchCost(parsed.value, store);
}
