/** Pure F1 domain logic for `shipwright cost` (pricing, budgets, summaries, arg parsing). */
import { err, ok, type Result } from "../../../shared/kernel/result";

export type ModelTier = "opus" | "sonnet" | "haiku";

export interface ModelRate {
  readonly inputPerM: number;
  readonly outputPerM: number;
}

export type ModelPricingTable = Readonly<Record<ModelTier, ModelRate>>;

export const DEFAULT_MODEL_PRICING: ModelPricingTable = {
  opus: { inputPerM: 5.0, outputPerM: 25.0 },
  sonnet: { inputPerM: 3.0, outputPerM: 15.0 },
  haiku: { inputPerM: 1.0, outputPerM: 5.0 },
};

export interface CostRecord {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly model: string;
  readonly stage: string;
  readonly issue: string;
  readonly costUsd: number;
  readonly costSource: "reported" | "estimated";
  readonly ts: string;
  readonly tsEpoch: number;
  readonly pr?: number;
  readonly pipelineId?: string;
  readonly repo?: string;
}

export interface CostOutcomeRecord {
  readonly pipelineId: string;
  readonly costUsd: number;
  readonly success: boolean;
  readonly model: string;
  readonly template: string;
  readonly ts: string;
  readonly tsEpoch: number;
}

export interface ContextEfficiencyEvent {
  readonly rawPromptChars: number;
  readonly trimmedPromptChars: number;
  readonly trimRatio: number;
  readonly budgetUtilization: number;
}

export interface RawBudgetState {
  readonly enabled: boolean;
  /** Preserved raw value so invalid/null enabled caps fail closed with exit 2. */
  readonly rawDailyBudget: unknown;
}

export type BudgetCheckResult =
  | { readonly code: 0; readonly status: "ok" | "unlimited" }
  | {
      readonly code: 1;
      readonly status: "warning";
      readonly pctUsed: number;
      readonly todaySpent: number;
      readonly limit: number;
    }
  | { readonly code: 2; readonly status: "exceeded" | "invalid"; readonly message: string };

export type CostCommandRequest =
  | { readonly kind: "help" }
  | {
      readonly kind: "show";
      readonly periodDays: number;
      readonly json: boolean;
      readonly byStage: boolean;
      readonly byIssue: boolean;
    }
  | { readonly kind: "budget-set"; readonly amountUsd: number }
  | { readonly kind: "budget-show" }
  | {
      readonly kind: "record";
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly model: string;
      readonly stage: string;
      readonly issue: string;
      readonly reportedUsd?: number;
      readonly pr?: number;
      readonly pipelineId?: string;
      readonly repo?: string;
    }
  | {
      readonly kind: "record-outcome";
      readonly pipelineId: string;
      readonly costUsd: number;
      readonly success: boolean;
      readonly model: string;
      readonly template: string;
    }
  | {
      readonly kind: "calculate";
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly model: string;
    }
  | { readonly kind: "remaining-budget" }
  | { readonly kind: "check-budget"; readonly estimatedUsd: number }
  | { readonly kind: "efficiency"; readonly json: boolean }
  | {
      readonly kind: "update-pricing";
      readonly model?: ModelTier;
      readonly inputPerM?: number;
      readonly outputPerM?: number;
    };

export function resolveModelTier(model: string): ModelTier {
  const m = model.trim().toLowerCase();
  if (m === "opus" || m.startsWith("claude-opus-")) return "opus";
  if (m === "haiku" || m.startsWith("claude-haiku-")) return "haiku";
  return "sonnet";
}

export function calculateTokenCost(
  inputTokens: number,
  outputTokens: number,
  model: string,
  pricing: ModelPricingTable = DEFAULT_MODEL_PRICING,
): number {
  const rate = pricing[resolveModelTier(model)];
  const raw =
    (Math.max(0, inputTokens) / 1_000_000) * rate.inputPerM +
    (Math.max(0, outputTokens) / 1_000_000) * rate.outputPerM;
  return Number(raw.toFixed(4));
}

export function parseBudgetNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 ? raw : null;
  if (typeof raw === "string" && /^[0-9]+\.?[0-9]*$/.test(raw.trim())) {
    const n = Number(raw.trim());
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  return null;
}

/** Shared fail-closed daily budget evaluation matching sw-cost.sh and the TS gate. */
export function evaluateDailyBudget(
  budget: RawBudgetState,
  todaySpentUsd: number,
  estimatedUsd: number,
): BudgetCheckResult {
  if (!budget.enabled) return { code: 0, status: "ok" };
  const limit = parseBudgetNumber(budget.rawDailyBudget);
  if (limit === null) {
    return {
      code: 2,
      status: "invalid",
      message: `Budget is enabled but daily_budget_usd is not a number (${String(budget.rawDailyBudget)}); fix it with: shipwright cost budget set <usd>`,
    };
  }
  if (limit === 0) return { code: 0, status: "unlimited" };
  const projected = Number((todaySpentUsd + Math.max(0, estimatedUsd)).toFixed(4));
  if (projected > limit || todaySpentUsd >= limit) {
    return {
      code: 2,
      status: "exceeded",
      message: `Budget exceeded! Today: $${todaySpentUsd.toFixed(2)} + estimated $${estimatedUsd.toFixed(2)} > $${limit.toFixed(2)} daily limit`,
    };
  }
  const pctUsed = Math.round((todaySpentUsd / limit) * 100);
  if (pctUsed >= 80) {
    return { code: 1, status: "warning", pctUsed, todaySpent: todaySpentUsd, limit };
  }
  return { code: 0, status: "ok" };
}

function parseNonNegNumber(raw: string | undefined, fallback = 0): number {
  if (!raw || !/^[0-9]*\.?[0-9]+$/.test(raw.trim())) return fallback;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function parseNonNegInt(raw: string | undefined, fallback = 0): number {
  if (!raw || !/^[0-9]+$/.test(raw.trim())) return fallback;
  return Number.parseInt(raw.trim(), 10);
}

function parseShowArgs(rest: readonly string[]): CostCommandRequest {
  let periodDays = 7;
  let json = false;
  let byStage = false;
  let byIssue = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    if (a === "--period") {
      periodDays = Math.max(1, parseNonNegInt(rest[i + 1], 7));
      i++;
    } else if (a.startsWith("--period=")) {
      periodDays = Math.max(1, parseNonNegInt(a.slice("--period=".length), 7));
    } else if (a === "--json") json = true;
    else if (a === "--by-stage") byStage = true;
    else if (a === "--by-issue") byIssue = true;
  }
  return { kind: "show", periodDays, json, byStage, byIssue };
}

function parseBudgetArgs(rest: readonly string[]): Result<CostCommandRequest, string> {
  const sub = rest[0] ?? "show";
  if (sub === "show") return ok({ kind: "budget-show" });
  if (sub === "set") {
    const raw = rest[1] ?? "";
    if (!raw) return err("Usage: shipwright cost budget set <amount_usd>");
    if (!/^[0-9]+\.?[0-9]*$/.test(raw)) {
      return err(`Invalid amount: ${raw} (must be a positive number)`);
    }
    return ok({ kind: "budget-set", amountUsd: Number(raw) });
  }
  return err(`Unknown budget command: ${sub}`);
}

function parseUpdatePricingArgs(rest: readonly string[]): Result<CostCommandRequest, string> {
  const model = rest[0];
  if (!model) return ok({ kind: "update-pricing" });
  if (model !== "opus" && model !== "sonnet" && model !== "haiku") {
    return err(`Unknown model: ${model} (expected opus, sonnet, or haiku)`);
  }
  const inRaw = rest[1] ?? "";
  const outRaw = rest[2] ?? "";
  if (!inRaw || !outRaw) {
    return err("Usage: shipwright cost update-pricing <model> <input_per_m> <output_per_m>");
  }
  if (!/^[0-9]+\.?[0-9]*$/.test(inRaw)) return err(`Invalid input price: ${inRaw}`);
  if (!/^[0-9]+\.?[0-9]*$/.test(outRaw)) return err(`Invalid output price: ${outRaw}`);
  return ok({
    kind: "update-pricing",
    model,
    inputPerM: Number(inRaw),
    outputPerM: Number(outRaw),
  });
}

function parseRecordArgs(rest: readonly string[]): CostCommandRequest {
  const reported =
    rest[5] && /^[0-9]*\.?[0-9]+$/.test(rest[5]) && Number(rest[5]) > 0
      ? Number(rest[5])
      : undefined;
  const pr = rest[6] && /^[0-9]+$/.test(rest[6]) ? Number.parseInt(rest[6], 10) : undefined;
  return {
    kind: "record",
    inputTokens: parseNonNegInt(rest[0], 0),
    outputTokens: parseNonNegInt(rest[1], 0),
    model: rest[2] || "sonnet",
    stage: rest[3] || "unknown",
    issue: rest[4] || "",
    ...(reported !== undefined ? { reportedUsd: reported } : {}),
    ...(pr !== undefined ? { pr } : {}),
    ...(rest[7] ? { pipelineId: rest[7] } : {}),
    ...(rest[8] ? { repo: rest[8] } : {}),
  };
}

export function parseCostArgs(argv: readonly string[]): Result<CostCommandRequest, string> {
  const sub = argv[0] ?? "help";
  const rest = argv.slice(1);
  if (sub === "help" || sub === "--help" || sub === "-h") return ok({ kind: "help" });
  if (sub === "show") return ok(parseShowArgs(rest));
  if (sub === "budget") return parseBudgetArgs(rest);
  if (sub === "record") return ok(parseRecordArgs(rest));
  if (sub === "record-outcome") {
    return ok({
      kind: "record-outcome",
      pipelineId: rest[0] || "unknown",
      costUsd: parseNonNegNumber(rest[1], 0),
      success: rest[2] === "true",
      model: rest[3] || "sonnet",
      template: rest[4] || "standard",
    });
  }
  if (sub === "calculate") {
    return ok({
      kind: "calculate",
      inputTokens: parseNonNegInt(rest[0], 0),
      outputTokens: parseNonNegInt(rest[1], 0),
      model: rest[2] || "sonnet",
    });
  }
  if (sub === "remaining-budget") return ok({ kind: "remaining-budget" });
  if (sub === "check-budget")
    return ok({ kind: "check-budget", estimatedUsd: parseNonNegNumber(rest[0], 0) });
  if (sub === "efficiency") return ok({ kind: "efficiency", json: rest.includes("--json") });
  if (sub === "update-pricing") return parseUpdatePricingArgs(rest);
  return err(`Unknown command: ${sub}`);
}
