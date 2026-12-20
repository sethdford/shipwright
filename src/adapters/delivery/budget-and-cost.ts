import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  BudgetChecker,
  CommandRunner,
  DailyBudgetStatus,
  PipelineCostEntry,
  PipelineCostRecorder,
  PipelineDeployPort,
  PipelineDeployRequest,
  PipelineDeployResult,
  PipelinePreflightPort,
} from "../../contexts/delivery";
import { calculateTokenCost } from "../../contexts/intelligence";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { resolvePaths } from "../paths";
import { runOrFail } from "../process/run-or-fail";
import { DurabilityCostStore } from "../state/durability-cost-store";
import { JsonCostLedger } from "../state/json-cost-ledger";
import { definedEnv } from "./git-loop-ops";

/** Checks daily budget against `JsonCostLedger` (`$SHIPWRIGHT_STATE_DIR` or legacy `~/.shipwright`). */
export class LedgerBudgetChecker implements BudgetChecker {
  private readonly primary: JsonCostLedger;
  private readonly fallback: JsonCostLedger | null;

  constructor(
    env: Readonly<Record<string, string | undefined>>,
    private readonly nowMs: () => number = () => Date.now(),
  ) {
    const paths = resolvePaths(env);
    const legacyDir = join(paths.home, ".shipwright");
    this.primary = new JsonCostLedger(paths.stateDir);
    this.fallback = legacyDir === paths.stateDir ? null : new JsonCostLedger(legacyDir);
  }

  async checkDailyBudget(): Promise<Result<DailyBudgetStatus, AdapterError>> {
    let read = await this.primary.read();
    if (read.ok && !read.value.budget && this.fallback) {
      const alt = await this.fallback.read();
      if (alt.ok && alt.value.budget) read = alt;
    }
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

/**
 * F5-compliant pipeline cost recorder: writes cost rows directly to `DurabilityCostStore`
 * (SQLite M1/M2 or Postgres M3) with pure-TS pricing fallback, and optionally mirrors to
 * `sw-cost.sh` when present without ever failing on missing legacy bash scripts.
 */
export class DurabilityCostRecorder implements PipelineCostRecorder {
  private readonly store: DurabilityCostStore;
  private readonly legacy: ScriptCostRecorder | null;

  constructor(
    durability: Durability,
    env: Readonly<Record<string, string | undefined>>,
    runner?: ProcessRunner,
    scriptDir?: string,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.store = new DurabilityCostStore(durability, resolvePaths(env).home, clock);
    this.legacy = runner && scriptDir ? new ScriptCostRecorder(runner, env, scriptDir) : null;
  }

  async record(entry: PipelineCostEntry): Promise<void> {
    const now = this.clock();
    const model = entry.model || "opus";
    const costUsd =
      entry.costUsd > 0
        ? entry.costUsd
        : calculateTokenCost(entry.inputTokens, entry.outputTokens, model);
    await this.store.appendCostEntry({
      inputTokens: entry.inputTokens,
      outputTokens: entry.outputTokens,
      model,
      stage: "pipeline",
      issue: entry.issueNumber ? entry.issueNumber.replace(/^#/, "") : "",
      costUsd,
      costSource: entry.costUsd > 0 ? "reported" : "estimated",
      ts: now.toISOString(),
      tsEpoch: Math.floor(now.getTime() / 1000),
    });
    if (this.legacy) {
      await this.legacy.record(entry).catch(() => undefined);
    }
  }
}

/** Runs an operator-configured `SHIPWRIGHT_DEPLOY_CMD` via the F9-scrubbed `CommandRunner`. */
export class CommandPipelineDeployAdapter implements PipelineDeployPort {
  constructor(
    private readonly commands: CommandRunner,
    private readonly deployCmd: string,
    private readonly environment = "production",
  ) {}

  async deploy(req: PipelineDeployRequest): Promise<Result<PipelineDeployResult, AdapterError>> {
    const res = await this.commands.run(this.deployCmd, req.repoRoot, 300_000);
    if (!res.ok) return res;
    if (!res.value.passed) {
      return err({
        kind: "failed",
        message: `deploy command failed: ${res.value.tail.trim() || this.deployCmd}`,
      });
    }
    const envName = this.environment || req.environment;
    return ok({
      deployed: true,
      environment: envName,
      summary: `Executed deploy command (${this.deployCmd}) for ${req.branch}`,
    });
  }
}

/** Preflight checker verifying required CLI tools (`git`, `claude`) and CLI router availability. */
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
    const swRouter = join(this.scriptDir, "sw");
    const loopScript = join(this.scriptDir, "sw-loop.sh");
    if (!existsSync(swRouter) && !existsSync(loopScript)) {
      return err({
        kind: "failed",
        message: `Required shipwright CLI router not found at ${swRouter}`,
      });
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
