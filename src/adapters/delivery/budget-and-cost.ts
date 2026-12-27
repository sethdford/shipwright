import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  AgentCost,
  AgentCostRecorder,
  BudgetChecker,
  CommandRunner,
  DailyBudgetStatus,
  PipelineDeployPort,
  PipelineDeployRequest,
  PipelineDeployResult,
  PipelinePreflightPort,
} from "../../contexts/delivery";
import { calculateTokenCost } from "../../contexts/intelligence";
import { evaluateBudget } from "../../contexts/orchestration";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { resolvePaths } from "../paths";
import { runOrFail } from "../process/run-or-fail";
import { DurabilityCostLedger } from "../state/durability-cost-ledger";
import { DurabilityCostStore } from "../state/durability-cost-store";
import { definedEnv } from "./git-loop-ops";

/**
 * Applies the dispatch gate's daily-cap rule (ADR-0007) before each stage and loop iteration, to
 * what this deployment spent. What other GitHub runs spent stops a new run at the gate, not one
 * that is already going: that one has its own limit.
 */
export class LedgerBudgetChecker implements BudgetChecker {
  private readonly ledger: DurabilityCostLedger;

  constructor(
    env: Readonly<Record<string, string | undefined>>,
    durability: Durability,
    private readonly nowMs: () => number = () => Date.now(),
  ) {
    this.ledger = new DurabilityCostLedger(durability, resolvePaths(env).home);
  }

  async checkDailyBudget(): Promise<Result<DailyBudgetStatus, AdapterError>> {
    const read = await this.ledger.read();
    if (!read.ok) return read;
    const v = evaluateBudget(read.value.budget, read.value.entries, this.nowMs());
    return ok({ exhausted: !v.allowed, spentUsd: v.spentTodayUsd, limitUsd: v.limitUsd });
  }
}

/** Records pipeline cost rows via `sw-cost.sh` when present (keeps JSON writes out of TS adapters). */
export class ScriptCostRecorder implements AgentCostRecorder {
  private readonly env: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
    private readonly scriptDir: string,
  ) {
    this.env = definedEnv(env);
  }

  async record(entry: AgentCost): Promise<void> {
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
 * (SQLite M1/M2 or Postgres M3) with pure-TS pricing fallback — zero legacy `sw-cost.sh` writes.
 */
export class DurabilityCostRecorder implements AgentCostRecorder {
  private readonly store: DurabilityCostStore;

  constructor(
    durability: Durability,
    env: Readonly<Record<string, string | undefined>>,
    private readonly clock: () => Date = () => new Date(),
    private readonly stage = "pipeline",
  ) {
    this.store = new DurabilityCostStore(durability, resolvePaths(env).home, clock);
  }

  async record(entry: AgentCost): Promise<void> {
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
      stage: this.stage,
      issue: entry.issueNumber ? entry.issueNumber.replace(/^#/, "") : "",
      costUsd,
      costSource: entry.costUsd > 0 ? "reported" : "estimated",
      ts: now.toISOString(),
      tsEpoch: Math.floor(now.getTime() / 1000),
    });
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

/** Runs `SHIPWRIGHT_ROLLBACK_CMD`, the same way as the deploy command. */
export const rollbackCommand =
  (commands: CommandRunner, command: string) =>
  async (repoRoot: string): Promise<Result<void, AdapterError>> => {
    const res = await commands.run(command, repoRoot, 300_000);
    if (!res.ok) return res;
    if (res.value.passed) return ok(undefined);
    return err({ kind: "failed", message: res.value.tail.trim() || `${command} failed` });
  };

/** Preflight checker verifying required CLI tools (`git`, `claude`) and loop/router availability. */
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
    const swRouter = join(this.scriptDir, "sw");
    if (!existsSync(loopScript) && !existsSync(swRouter)) {
      return err({
        kind: "failed",
        message: `Required sw-loop.sh (or shipwright CLI router) not found at ${loopScript}`,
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
    return this.gitIsNewEnough();
  }

  /** An older git fails only in the middle of a run, and then as "the acceptance test writer failed". */
  private async gitIsNewEnough(): Promise<Result<void, AdapterError>> {
    const argv = ["git", "--version"];
    const { stdout } = await runOrFail(this.runner, { argv, env: this.env, timeoutMs: 10_000 });
    const [, major, minor] = /^git version (\d+)\.(\d+)/.exec(stdout) ?? [];
    if (!major || Number(major) > 2 || (major === "2" && Number(minor) >= 40)) return ok(undefined);
    const message = `git 2.40 or newer is needed, and this is ${major}.${minor}. Debian 12 ships 2.39.`;
    return err({ kind: "failed", message });
  }
}
