import { join } from "node:path";
import { githubRunCosts } from "../../contexts/intelligence";
import type { CostEntry, CostLedger, DailyBudget } from "../../contexts/orchestration";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { durabilityFailure } from "../../shared/kernel/work-lease";
import { resolvePaths } from "../paths";
import { BUDGET_RUN_ID, COSTS_RUN_ID, DurabilityCostStore } from "./durability-cost-store";
import { JsonCostLedger } from "./json-cost-ledger";
import { RunHistoryReader } from "./run-history-reader";

/**
 * The spend and the daily cap that `shipwright cost` and the pipeline record, for every gate that
 * asks "may we spend more?". Reads the same store they write (durability.db, plus the JSON files
 * older versions left in `~/.shipwright`). Anything unreadable is an error, never "no spend".
 */
export class DurabilityCostLedger implements CostLedger {
  private readonly store: DurabilityCostStore;
  private readonly legacy: JsonCostLedger;

  constructor(
    private readonly durability: Durability,
    homeDir: string,
    /** Given: the runs on GitHub count too. Without it, only what this deployment wrote itself. */
    private readonly history?: RunHistoryReader,
  ) {
    this.store = new DurabilityCostStore(durability, homeDir);
    this.legacy = new JsonCostLedger(join(homeDir, ".shipwright"));
  }

  /** Everything that was spent: by this deployment, and by the runs on GitHub. */
  static withGithubRuns(env: Readonly<Record<string, string | undefined>>, durability: Durability) {
    const history = RunHistoryReader.fromEnv(env);
    return new DurabilityCostLedger(durability, resolvePaths(env).home, history);
  }

  async read() {
    // The store skips what it cannot read, so check each source strictly first.
    const legacy = await this.legacy.read();
    if (!legacy.ok) return legacy;
    let journaled = 0;
    for (const runId of [BUDGET_RUN_ID, COSTS_RUN_ID]) {
      const journal = await this.durability.journal.read(runId);
      if (!journal.ok) return err(durabilityFailure(journal.error));
      journaled += journal.value.length;
    }
    const budget = await this.readBudget();
    if (!budget.ok) return budget;
    const own = await this.store.readCostEntries();
    const github = this.history ? githubRunCosts(await this.history.events(), own) : [];
    const entries = [...own, ...github].map(
      (e): CostEntry => ({
        costUsd: e.costUsd,
        atEpochS: e.tsEpoch,
        ...(e.issue && { issue: e.issue }),
      }),
    );
    return ok({
      budget: budget.value,
      entries,
      present: legacy.value.present || journaled + github.length > 0,
    });
  }

  private async readBudget(): Promise<Result<DailyBudget | null, AdapterError>> {
    const { enabled, rawDailyBudget } = await this.store.readBudget();
    if (!enabled) return ok(null);
    if (typeof rawDailyBudget !== "number" || !Number.isFinite(rawDailyBudget)) {
      return err({ kind: "failed", message: `daily budget is not a number: ${rawDailyBudget}` });
    }
    return ok(rawDailyBudget > 0 ? { limitUsd: rawDailyBudget } : null);
  }
}
