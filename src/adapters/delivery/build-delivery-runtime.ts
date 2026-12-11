import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  CommandOutcome,
  CommandRunner,
  LoopPorts,
  PipelinePorts,
} from "../../contexts/delivery";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { ok, type Result } from "../../shared/kernel/result";
import { createAgentRunner } from "../agent/sandbox-resolver";
import { GhGithubWriter } from "../github/gh-github-writer";
import { BunProcessRunner } from "../process/bun-process-runner";
import { runOrFail } from "../process/run-or-fail";
import { NodeFileReader } from "../state/node-file-reader";
import { LedgerBudgetChecker, ScriptCostRecorder, ShellPipelinePreflight } from "./budget-and-cost";
import { FsPipelineTemplateLoader } from "./fs-template-loader";
import { GhPipelineReader } from "./gh-pipeline-reader";
import { definedEnv, GitLoopOps } from "./git-loop-ops";
import { ScriptPatchHandoff } from "./git-patch-handoff";
import { GitPipelineOps } from "./git-pipeline-ops";
import { SubprocessPipelineLoopRunner } from "./pipeline-loop-runner";
import { FsTextArtifactStore } from "./text-artifact-store";

class DeliveryCommandRunner implements CommandRunner {
  private readonly env: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
  ) {
    this.env = definedEnv(env);
  }

  async run(
    command: string,
    cwd: string,
    timeoutMs: number,
  ): Promise<Result<CommandOutcome, AdapterError>> {
    const r = await runOrFail(this.runner, {
      argv: ["bash", "-lc", command],
      cwd,
      env: this.env,
      timeoutMs,
    });
    const combined = `${r.stdout}${r.stderr ? `\n${r.stderr}` : ""}`.trim();
    return ok({
      passed: !r.timedOut && r.exitCode === 0,
      timedOut: r.timedOut,
      tail: combined.split("\n").slice(-80).join("\n"),
    });
  }
}

function resolveScriptDir(
  env: Readonly<Record<string, string | undefined>>,
  shipwrightRoot: string,
): string {
  if (env.SHIPWRIGHT_SCRIPT_DIR && existsSync(env.SHIPWRIGHT_SCRIPT_DIR)) {
    return env.SHIPWRIGHT_SCRIPT_DIR;
  }
  return join(shipwrightRoot, "scripts");
}

/** Resolves the Shipwright repo root from this module's location (`src/adapters/delivery/`). */
export function defaultShipwrightRoot(): string {
  return dirname(dirname(dirname(import.meta.dir)));
}

const warnSandboxFallback = (reason: string) => {
  process.stderr.write(`⚠ ${reason}\n`);
};

/** Builds production `LoopPorts` backed by SQLite `Durability` and ADR-0006/F9 `AgentRunner`. */
export function buildLoopPorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  cwd: () => string = () => process.cwd(),
): LoopPorts {
  const runner = new BunProcessRunner();
  const cleanEnv = definedEnv(env);
  return {
    durability,
    agent: createAgentRunner(runner, env, {
      readOnlyWorkspace: false,
      onFallback: warnSandboxFallback,
    }),
    commands: new DeliveryCommandRunner(runner, env),
    git: new GitLoopOps(runner, env),
    artifacts: new FsTextArtifactStore(),
    files: new NodeFileReader(),
    budget: new LedgerBudgetChecker(env),
    now: () => Date.now(),
    sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
    cwd,
    checkClaudeAvailable: async () => {
      const r = await runOrFail(runner, {
        argv: ["which", "claude"],
        env: cleanEnv,
        timeoutMs: 10_000,
      });
      return r.exitCode === 0;
    },
  };
}

/** Builds production `PipelinePorts` backed by SQLite `Durability`, F10 `GhGithubWriter`, and ADR-0006/0011 isolation. */
export function buildPipelinePorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  cwd: () => string = () => process.cwd(),
  shipwrightRoot: string = defaultShipwrightRoot(),
): PipelinePorts {
  const runner = new BunProcessRunner();
  const scriptDir = resolveScriptDir(env, shipwrightRoot);
  return {
    durability,
    agent: createAgentRunner(runner, env, {
      readOnlyWorkspace: true,
      onFallback: warnSandboxFallback,
    }),
    commands: new DeliveryCommandRunner(runner, env),
    git: new GitPipelineOps(runner, env),
    handoff: new ScriptPatchHandoff(runner, env, scriptDir, join(shipwrightRoot, "scripts")),
    githubReader: new GhPipelineReader(runner, env),
    githubWriter: new GhGithubWriter(runner, durability.sideEffects),
    artifacts: new FsTextArtifactStore(),
    templates: new FsPipelineTemplateLoader(env, join(shipwrightRoot, "templates", "pipelines")),
    loopRunner: new SubprocessPipelineLoopRunner(runner, env),
    costs: new ScriptCostRecorder(runner, env, scriptDir),
    preflight: new ShellPipelinePreflight(runner, env, scriptDir),
    now: () => Date.now(),
    cwd,
  };
}
