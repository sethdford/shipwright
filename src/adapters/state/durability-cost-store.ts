import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type ContextEfficiencyEvent,
  type CostOutcomeRecord,
  type CostRecord,
  type CostStore,
  DEFAULT_MODEL_PRICING,
  type ModelPricingTable,
  type ModelTier,
  type RawBudgetState,
} from "../../contexts/intelligence";
import type { Durability, JournalEntry } from "../../shared/kernel/durability";
import { type RunSummary, summarizeRuns } from "../../shared/kernel/run-summary";
import { RunHistoryReader } from "./run-history-reader";
import { withStateLease } from "./state-lease";

export const COSTS_RUN_ID = "intelligence:costs";
export const BUDGET_RUN_ID = "intelligence:budget";
const PRICING_RUN_ID = "intelligence:pricing";
const OUTCOMES_RUN_ID = "intelligence:outcomes";

function safeReadJson(path: string): unknown | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function normalizeLegacyCostEntry(raw: Record<string, unknown>): CostRecord {
  return {
    inputTokens: Number(raw.input_tokens ?? raw.inputTokens ?? 0) || 0,
    outputTokens: Number(raw.output_tokens ?? raw.outputTokens ?? 0) || 0,
    model: String(raw.model ?? "sonnet"),
    stage: String(raw.stage ?? "unknown"),
    issue: String(raw.issue ?? ""),
    costUsd: Number(raw.cost_usd ?? raw.costUsd ?? 0) || 0,
    costSource:
      raw.cost_source === "reported" || raw.costSource === "reported" ? "reported" : "estimated",
    ts: String(raw.ts ?? ""),
    tsEpoch: Number(raw.ts_epoch ?? raw.tsEpoch ?? 0) || 0,
  };
}

function readLegacyContextEvents(eventsPath: string): ContextEfficiencyEvent[] {
  if (!existsSync(eventsPath)) return [];
  const out: ContextEfficiencyEvent[] = [];
  for (const line of readFileSync(eventsPath, "utf8").split("\n")) {
    if (!line.includes("loop.context_efficiency")) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (obj.type !== "loop.context_efficiency") continue;
      out.push({
        rawPromptChars: Number(obj.raw_prompt_chars ?? 0) || 0,
        trimmedPromptChars: Number(obj.trimmed_prompt_chars ?? 0) || 0,
        trimRatio: Number(obj.trim_ratio ?? 0) || 0,
        budgetUtilization: Number(obj.budget_utilization ?? 0) || 0,
      });
    } catch {
      /* ignore malformed line */
    }
  }
  return out.slice(-200);
}

/**
 * F5-compliant `CostStore` backed by `Durability` `RunJournal` (SQLite M1/M2 or Postgres M3).
 * Writes go exclusively to `Durability` (atomic, lock-free under concurrency, zero ad-hoc JSON writes);
 * legacy `~/.shipwright/{costs,budget,model-pricing,cost-outcomes}.json` and `events.jsonl` are read-only fallbacks.
 */
export class DurabilityCostStore implements CostStore {
  private readonly legacyDir: string;

  constructor(
    private readonly durability: Durability,
    homeDir: string,
    private readonly clock: () => Date = () => new Date(),
    private readonly history: RunHistoryReader = new RunHistoryReader(homeDir),
  ) {
    this.legacyDir = join(homeDir, ".shipwright");
  }

  private async appendJournal(
    runId: string,
    type: string,
    data: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const res = await withStateLease(this.durability, runId, async (fence) => {
      const appended = await this.durability.journal.append(fence, {
        type,
        at: this.clock().toISOString(),
        data,
      });
      if (!appended.ok) {
        return {
          ok: false as const,
          error: {
            kind:
              appended.error.kind === "transient" ? ("transient" as const) : ("failed" as const),
            message: appended.error.message,
          },
        };
      }
      return appended;
    });
    if (!res.ok) throw new Error(res.error.message);
  }

  /** Not being able to read is an error, never "no spend" or "no budget". */
  private async readJournal(runId: string): Promise<readonly JournalEntry[]> {
    const entries = await this.durability.journal.read(runId);
    if (!entries.ok) throw new Error(entries.error.message);
    return entries.value;
  }

  async readCostEntries(): Promise<readonly CostRecord[]> {
    const legacy = safeReadJson(join(this.legacyDir, "costs.json")) as {
      entries?: unknown[];
    } | null;
    const fromLegacy = Array.isArray(legacy?.entries)
      ? legacy.entries
          .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === "object"))
          .map(normalizeLegacyCostEntry)
      : [];
    const fromJournal = (await this.readJournal(COSTS_RUN_ID))
      .filter((e) => e.type === "cost.record")
      .map((e) => normalizeLegacyCostEntry(e.data as Record<string, unknown>));
    return [...fromLegacy, ...fromJournal];
  }

  async appendCostEntry(entry: CostRecord): Promise<void> {
    await this.appendJournal(
      COSTS_RUN_ID,
      "cost.record",
      entry as unknown as Readonly<Record<string, unknown>>,
    );
  }

  async readBudget(): Promise<RawBudgetState> {
    const lastEntry = (await this.readJournal(BUDGET_RUN_ID)).at(-1);
    const lastJournalMs = lastEntry ? Date.parse(lastEntry.at) : 0;

    const budgetPath = join(this.legacyDir, "budget.json");
    const legacyMtime = existsSync(budgetPath) ? statSync(budgetPath).mtimeMs : 0;
    if (legacyMtime > lastJournalMs) {
      const raw = safeReadJson(budgetPath) as {
        enabled?: unknown;
        daily_budget_usd?: unknown;
      } | null;
      if (raw) {
        return { enabled: raw.enabled === true, rawDailyBudget: raw.daily_budget_usd };
      }
    }
    if (lastEntry) {
      return {
        enabled: lastEntry.data.enabled === true,
        rawDailyBudget: lastEntry.data.daily_budget_usd,
      };
    }
    return { enabled: false, rawDailyBudget: 0 };
  }

  async writeBudget(amountUsd: number): Promise<void> {
    await this.appendJournal(BUDGET_RUN_ID, "cost.budget_set", {
      daily_budget_usd: amountUsd,
      enabled: true,
    });
  }

  async readPricing(): Promise<{
    readonly pricing: ModelPricingTable;
    readonly isCustom: boolean;
  }> {
    const journal = await this.readJournal(PRICING_RUN_ID);
    const mutable = {
      opus: { ...DEFAULT_MODEL_PRICING.opus },
      sonnet: { ...DEFAULT_MODEL_PRICING.sonnet },
      haiku: { ...DEFAULT_MODEL_PRICING.haiku },
    };
    let isCustom = false;
    const legacy = safeReadJson(join(this.legacyDir, "model-pricing.json")) as Record<
      string,
      { input_per_m?: number; output_per_m?: number }
    > | null;
    if (legacy) {
      for (const tier of ["opus", "sonnet", "haiku"] as const) {
        const row = legacy[tier];
        if (row && typeof row.input_per_m === "number" && typeof row.output_per_m === "number") {
          mutable[tier] = { inputPerM: row.input_per_m, outputPerM: row.output_per_m };
          isCustom = true;
        }
      }
    }
    for (const entry of journal) {
      const tier = entry.data.model as ModelTier;
      if (tier === "opus" || tier === "sonnet" || tier === "haiku") {
        mutable[tier] = {
          inputPerM: Number(entry.data.inputPerM),
          outputPerM: Number(entry.data.outputPerM),
        };
        isCustom = true;
      }
    }
    return { pricing: mutable, isCustom };
  }

  async writePricing(model: ModelTier, inputPerM: number, outputPerM: number): Promise<void> {
    await this.appendJournal(PRICING_RUN_ID, "cost.pricing_updated", {
      model,
      inputPerM,
      outputPerM,
    });
  }

  async readOutcomes(): Promise<readonly CostOutcomeRecord[]> {
    const journal = await this.readJournal(OUTCOMES_RUN_ID);
    return journal.map((e) => e.data as unknown as CostOutcomeRecord);
  }

  async appendOutcome(outcome: CostOutcomeRecord): Promise<void> {
    await this.appendJournal(
      OUTCOMES_RUN_ID,
      "cost.outcome",
      outcome as unknown as Readonly<Record<string, unknown>>,
    );
  }

  async readContextEfficiencyEvents(): Promise<readonly ContextEfficiencyEvent[]> {
    return readLegacyContextEvents(join(this.legacyDir, "events.jsonl"));
  }

  async readRunSummaries(): Promise<readonly RunSummary[]> {
    return summarizeRuns(await this.history.events());
  }

  now(): Date {
    return this.clock();
  }
}
