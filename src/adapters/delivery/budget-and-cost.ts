import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  BudgetChecker,
  DailyBudgetStatus,
  PipelineCostEntry,
  PipelineCostRecorder,
  PipelinePreflightPort,
} from "../../contexts/delivery";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { resolvePaths } from "../paths";
import { runOrFail } from "../process/run-or-fail";
import { JsonCostLedger } from "../state/json-cost-ledger";
import { definedEnv } from "./git-loop-ops";

/** Checks daily budget against `JsonCostLedger` (`~/.shipwright/budget.json` & `costs.json`). */
export class LedgerBudgetChecker implements BudgetChecker {
  private readonly ledger: JsonCostLedger;

  constructor(
    env: Readonly<Record<string, string | undefined>>,
    private readonly nowMs: () => number = () => Date.now(),
  ) {
    this.ledger = new JsonCostLedger(resolvePaths(env).stateDir);
  }

  async checkDailyBudget(): Promise<Result<DailyBudgetStatus, AdapterError>> {
    const read = await this.ledger.read();
    if (!read.ok) return read;
    const { budget, entries } = read.value;
    if (!budget) return ok({ exhausted: false, spentUsd: 0, limitUsd: null });
    const dayStartSec = Math.floor(this.nowMs() / 1000) - 86_400;
    const spentUsd = entries
      .filter((e) => e.atEpochS >= dayStartSec)
      .reduce((sum, e) => sum + e.costUsd, 0);
    return ok({ exhausted: spentUsd >= budget.limitUsd, spentUsd, limitUsd: budget.limitUsd });
  }
}

/** Records pipeline cost rows via `sw-cost.sh` when present (keeps JSON writes out of TS adapters). */
export class ScriptCostRecorder implements PipelineCostRecorder {
  private readonly env: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
    private readonly scriptDir: string,
  ) {
    this.env = definedEnv(env);
  }

  async record(entry: PipelineCostEntry): Promise<void> {
    const script = join(this.scriptDir, "sw-cost.sh");
    if (!existsSync(script)) return;
    const argv = [
      "bash",
      script,
      "record",
      String(entry.inputTokens),
      String(entry.outputTokens),
      entry.model || "opus",
      "pipeline",
      ...(entry.issueNumber ? [entry.issueNumber.replace(/^#/, "")] : []),
    ];
    await runOrFail(this.runner, { argv, env: this.env, timeoutMs: 30_000 });
  }
}

/** Preflight checker verifying required CLI tools (`git`, `claude`) and loop script availability. */
export class ShellPipelinePreflight implements PipelinePreflightPort {
  private readonly env: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
    private readonly scriptDir: string,
  ) {
    this.env = definedEnv(env);
  }

  async check(projectRoot: string): Promise<Result<void, AdapterError>> {
    const loopScript = join(this.scriptDir, "sw-loop.sh");
    if (!existsSync(loopScript)) {
      return err({ kind: "failed", message: `Required sw-loop.sh not found at ${loopScript}` });
    }
    for (const bin of ["git", "claude"]) {
      const r = await runOrFail(this.runner, {
        argv: ["which", bin],
        cwd: projectRoot,
        env: this.env,
        timeoutMs: 10_000,
      });
      if (r.exitCode !== 0) {
        return err({ kind: "failed", message: `Required tool not found on PATH: ${bin}` });
      }
    }
    return ok(undefined);
  }
}
