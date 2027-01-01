import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LoopPorts, PipelinePorts } from "../../contexts/delivery";
import type { Durability } from "../../shared/kernel/durability";
import { buildCliAgent } from "../agent/build-cli-agent";
import { secondReviewerOf } from "../agent/other-providers";
import { buildEnvPorts } from "../env/build-env-ports";
import { checkoutPreparer } from "../env/prepare-checkout";
import { buildFactPorts, factsMode, pipelineFacts } from "../env/repo-facts";
import { buildStewardPorts } from "../github/build-steward-ports";
import { GhGithubWriter } from "../github/gh-github-writer";
import { FetchDaemonNotifier } from "../orchestration/fetch-daemon-notifier";
import { resolvePaths } from "../paths";
import { BashCommandRunner, testEnv } from "../process/bash-command-runner";
import { BunProcessRunner } from "../process/bun-process-runner";
import { runOrFail } from "../process/run-or-fail";
import { FsWorkspaceStore } from "../state/fs-workspace-store";
import { NodeFileReader } from "../state/node-file-reader";
import {
  CommandPipelineDeployAdapter,
  DurabilityCostRecorder,
  LedgerBudgetChecker,
  rollbackCommand,
  ShellPipelinePreflight,
} from "./budget-and-cost";
import { foundRules } from "./found-rules";
import { FsPipelineTemplateLoader } from "./fs-template-loader";
import { GhPipelineReader } from "./gh-pipeline-reader";
import { GitBaseMerge } from "./git-base-merge";
import { definedEnv, GitLoopOps } from "./git-loop-ops";
import { ScriptPatchHandoff } from "./git-patch-handoff";
import { GitPipelineOps } from "./git-pipeline-ops";
import { GitProbeForkAdapter } from "./git-probe-fork";
import { HeartbeatRunPulse } from "./heartbeat-run-pulse";
import { httpStatus } from "./http-status";
import { LedgerCriticRubricAdapter } from "./ledger-critic-rubric";
import { mergeRecordOf } from "./merge-record-file";
import {
  buildPipelineIntelligenceAdapter,
  buildPipelineProofAdapter,
} from "./pipeline-intelligence";
import { SubprocessPipelineLoopRunner } from "./pipeline-loop-runner";
import { FileProgressMarkerWriter } from "./progress-marker";
import { FileReceiptKeyring } from "./receipt-keyring";
import { RepoModelLoopExplorer } from "./repo-explorer";
import { DurabilityRunLessons, LESSON_RUN_ENV } from "./run-lessons";
import { ScriptAcceptance } from "./script-acceptance";
import { FsTextArtifactStore } from "./text-artifact-store";

function resolveScriptDir(
  env: Readonly<Record<string, string | undefined>>,
  shipwrightRoot: string,
): string {
  if (env.SHIPWRIGHT_SCRIPT_DIR && existsSync(env.SHIPWRIGHT_SCRIPT_DIR)) {
    return env.SHIPWRIGHT_SCRIPT_DIR;
  }
  return join(shipwrightRoot, "scripts");
}

function resolveTestGateScript(scriptDir: string, shipwrightRoot: string): string | undefined {
  const primary = join(scriptDir, "lib", "test-gate-exec.sh");
  if (existsSync(primary)) return primary;
  const fallback = join(shipwrightRoot, "scripts", "lib", "test-gate-exec.sh");
  return existsSync(fallback) ? fallback : undefined;
}

/** Resolves the Shipwright repo root from this module's location (`src/adapters/delivery/`). */
export function defaultShipwrightRoot(): string {
  return dirname(dirname(dirname(import.meta.dir)));
}

function buildProgressMarker(env: Readonly<Record<string, string | undefined>>) {
  return env.PROGRESS_LAST_FILE && env.PROGRESS_MARKER_FILE
    ? new FileProgressMarkerWriter(
        env.PROGRESS_LAST_FILE,
        env.PROGRESS_MARKER_FILE,
        env.GITHUB_RUN_ID || "local",
      )
    : undefined;
}

function buildOptionalLoopPorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  runner: BunProcessRunner,
) {
  const progressMarker = buildProgressMarker(env);
  return {
    ...(progressMarker ? { progressMarker } : {}),
    probeFork: new GitProbeForkAdapter(runner, env),
    explorer: new RepoModelLoopExplorer(env),
    criticRubric: new LedgerCriticRubricAdapter(env),
    lessons: new DurabilityRunLessons(env, durability, runner),
    pipelineRunId: env[LESSON_RUN_ENV],
  };
}

/** Builds production `LoopPorts` backed by SQLite `Durability`, F9-scrubbed test execution, Probe-and-Resume fork, AST explorer, and `CliAgentRunner`. */
export function buildLoopPorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  cwd: () => string = () => process.cwd(),
  shipwrightRoot: string = defaultShipwrightRoot(),
): LoopPorts {
  const runner = new BunProcessRunner({ reapGroup: true });
  const scriptDir = resolveScriptDir(env, shipwrightRoot);
  const gateScript = resolveTestGateScript(scriptDir, shipwrightRoot);
  const cleanEnv = definedEnv(env);
  return {
    durability,
    agent: buildCliAgent(env, runner),
    commands: new BashCommandRunner(runner, testEnv(env), gateScript),
    git: new GitLoopOps(runner, env, gateScript),
    artifacts: new FsTextArtifactStore(),
    files: new NodeFileReader(),
    budget: new LedgerBudgetChecker(env, durability),
    costs: new DurabilityCostRecorder(durability, env, () => new Date(), "loop"),
    ...buildOptionalLoopPorts(env, durability, runner),
    lockedTests: new ScriptAcceptance(runner, env, join(shipwrightRoot, "scripts", "lib")),
    now: () => Date.now(),
    sleep,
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

const deployEnv = (env: Readonly<Record<string, string | undefined>>): string =>
  env.SHIPWRIGHT_DEPLOY_ENV?.trim() || "production";

/** What runs against production comes from the environment only: agents can edit a template. */
function deployPorts(
  commands: BashCommandRunner,
  env: Readonly<Record<string, string | undefined>>,
) {
  const deploy = env.SHIPWRIGHT_DEPLOY_CMD?.trim();
  const rollback = env.SHIPWRIGHT_ROLLBACK_CMD?.trim();
  return {
    ...(deploy
      ? { deploy: new CommandPipelineDeployAdapter(commands, deploy, deployEnv(env)) }
      : {}),
    ...(rollback ? { rollback: rollbackCommand(commands, rollback) } : {}),
  };
}

/** Builds production `PipelinePorts` backed by SQLite `Durability`, F9-scrubbed test execution, F10 `GhGithubWriter`, and ADR-0010/0011/0014/0019 adapters. */
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Whoever watches the run hears of it here: the CI watchdog, and the readers of heartbeats. */
const watchersOf = (env: Parameters<typeof buildProgressMarker>[0], cwd: string) => {
  const progressMarker = buildProgressMarker(env);
  const pulse = new HeartbeatRunPulse(new FsWorkspaceStore(new BunProcessRunner(), env, cwd));
  return progressMarker ? { progressMarker, pulse } : { pulse };
};

const ciRunOf = (env: Readonly<Record<string, string | undefined>>) =>
  env.GITHUB_RUN_ID && env.GITHUB_WORKFLOW_REF?.includes("/shipwright-pipeline.yml@")
    ? { ciRunId: env.GITHUB_RUN_ID }
    : {};

/** The run's checkout: git questions, merging the base in, and taking over an agent's patch. */
function gitPorts(
  runner: BunProcessRunner,
  env: Readonly<Record<string, string | undefined>>,
  scriptDir: string,
  shipwrightRoot: string,
): Pick<PipelinePorts, "git" | "baseMerge" | "handoff"> {
  return {
    git: new GitPipelineOps(runner, env),
    baseMerge: new GitBaseMerge(runner, env),
    handoff: new ScriptPatchHandoff(runner, env, scriptDir, join(shipwrightRoot, "scripts")),
  };
}

const OUTSIDE: Pick<PipelinePorts, "notify" | "sleep" | "httpStatus"> = {
  notify: (url, text) => new FetchDaemonNotifier().notify(url, text),
  sleep,
  httpStatus,
};

/** Packages for the checkout, and what works in the repository. */
function checkoutPorts(
  env: Readonly<Record<string, string | undefined>>,
  shipwrightRoot: string,
  durability: Durability,
): Pick<PipelinePorts, "prepareCheckout" | "facts"> {
  const open = () => durability;
  const facts = () => buildFactPorts(env, shipwrightRoot, open);
  const environments = () => buildEnvPorts(env, shipwrightRoot, open);
  const known = pipelineFacts(env, facts);
  const prove = factsMode(env) === "auto" ? facts : undefined;
  return {
    prepareCheckout: checkoutPreparer(env, environments, prove),
    facts: {
      proven: async (...at) => (await known?.proven(...at)) ?? null,
      brokenRules: foundRules(env, new BunProcessRunner()),
    },
  };
}

export function buildPipelinePorts(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  cwd: () => string = () => process.cwd(),
  shipwrightRoot: string = defaultShipwrightRoot(),
): PipelinePorts {
  const runner = new BunProcessRunner({ reapGroup: true });
  const scriptDir = resolveScriptDir(env, shipwrightRoot);
  const gateScript = resolveTestGateScript(scriptDir, shipwrightRoot);
  const commands = new BashCommandRunner(runner, testEnv(env), gateScript);
  return {
    durability,
    agent: buildCliAgent(env, runner),
    secondReviewer: secondReviewerOf(env) ?? undefined,
    commands,
    ...gitPorts(runner, env, scriptDir, shipwrightRoot),
    acceptance: new ScriptAcceptance(runner, env, join(shipwrightRoot, "scripts", "lib")),
    githubReader: new GhPipelineReader(runner, env),
    githubWriter: new GhGithubWriter(runner, durability.sideEffects, env),
    artifacts: new FsTextArtifactStore(),
    templates: new FsPipelineTemplateLoader(env, join(shipwrightRoot, "templates", "pipelines")),
    loopRunner: new SubprocessPipelineLoopRunner(runner, env, scriptDir),
    costs: new DurabilityCostRecorder(durability, env),
    preflight: new ShellPipelinePreflight(runner, env, scriptDir),
    intelligence: buildPipelineIntelligenceAdapter(env, durability, runner),
    lessons: new DurabilityRunLessons(env, durability, runner),
    receiptKeys: new FileReceiptKeyring(resolvePaths(env).home),
    mergeRecord: mergeRecordOf(env),
    proof: buildPipelineProofAdapter(env, shipwrightRoot, durability),
    steward: buildStewardPorts(cwd(), env, durability),
    ...deployPorts(commands, env),
    ...watchersOf(env, cwd()),
    ...ciRunOf(env),
    ...checkoutPorts(env, shipwrightRoot, durability),
    ...OUTSIDE,
    budget: new LedgerBudgetChecker(env, durability),
    now: () => Date.now(),
    cwd,
  };
}
