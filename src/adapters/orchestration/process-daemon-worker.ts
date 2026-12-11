import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  DaemonWorkerPort,
  JobPollResult,
  SpawnedJob,
  SpawnPipelineSpec,
} from "../../contexts/orchestration";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { applySandboxEnvDefaults } from "../agent/sandbox-resolver";
import { runOrFail } from "../process/run-or-fail";

interface RunningHandle {
  readonly proc: ReturnType<typeof Bun.spawn>;
  readonly logPath: string;
  exited: boolean;
  exitCode: number;
}

/** Builds the argv for a daemon-spawned pipeline worker, preferring `sw pipeline` (TS). */
export function buildPipelineArgv(scriptDir: string, spec: SpawnPipelineSpec): string[] {
  const swBin = join(scriptDir, "sw");
  const entry = existsSync(swBin) ? [swBin, "pipeline"] : [join(scriptDir, "sw-pipeline.sh")];
  return [
    ...entry,
    "start",
    "--issue",
    String(spec.issue),
    "--pipeline",
    spec.template,
    ...(spec.skipGates ? ["--skip-gates"] : []),
    ...(spec.model ? ["--model", spec.model] : []),
  ];
}

/** Builds the child-process env for a daemon worker, propagating ADR-0006 sandbox defaults. */
export function buildWorkerEnv(
  env: Readonly<Record<string, string | undefined>>,
  stateDir: string,
  spec: SpawnPipelineSpec,
): Record<string, string | undefined> {
  return applySandboxEnvDefaults({ ...env, SHIPWRIGHT_STATE_DIR: stateDir }, spec.sandbox);
}

/** Spawns isolated git worktrees and `sw pipeline` child workers for `shipwright daemon`. */
export class ProcessDaemonWorker implements DaemonWorkerPort {
  private readonly handles = new Map<number, RunningHandle>();

  constructor(
    private readonly runner: ProcessRunner,
    private readonly cwd: string,
    private readonly scriptDir: string,
    private readonly stateDir: string,
    private readonly env: Readonly<Record<string, string | undefined>>,
  ) {}

  private async ensureWorktree(
    spec: SpawnPipelineSpec,
  ): Promise<Result<{ readonly worktree: string; readonly branch: string }, AdapterError>> {
    const worktreeRoot = join(this.stateDir, "worktrees");
    const worktree = join(worktreeRoot, `daemon-issue-${spec.issue}`);
    const branch = `daemon/issue-${spec.issue}`;
    mkdirSync(worktreeRoot, { recursive: true });
    if (!existsSync(worktree)) {
      const wt = await runOrFail(this.runner, {
        argv: ["git", "worktree", "add", "-B", branch, worktree, spec.baseBranch],
        cwd: this.cwd,
        timeoutMs: 30_000,
      });
      if (wt.exitCode !== 0) {
        return err({ kind: "failed", message: wt.stderr.trim() || "git worktree add failed" });
      }
    }
    return ok({ worktree, branch });
  }

  async spawnPipeline(spec: SpawnPipelineSpec): Promise<Result<SpawnedJob, AdapterError>> {
    const wt = await this.ensureWorktree(spec);
    if (!wt.ok) return wt;
    const logDir = join(this.stateDir, "logs");
    mkdirSync(logDir, { recursive: true });
    const logPath = join(logDir, `issue-${spec.issue}.log`);
    const logFile = Bun.file(logPath);
    const proc = Bun.spawn(buildPipelineArgv(this.scriptDir, spec), {
      cwd: wt.value.worktree,
      env: buildWorkerEnv(this.env, this.stateDir, spec),
      stdout: logFile,
      stderr: logFile,
    });
    const handle: RunningHandle = { proc, logPath, exited: false, exitCode: 0 };
    void proc.exited.then((code) => {
      handle.exited = true;
      handle.exitCode = code;
    });
    this.handles.set(spec.issue, handle);
    const nowMs = Date.now();
    return ok({
      issue: spec.issue,
      title: spec.title,
      pid: proc.pid,
      worktree: wt.value.worktree,
      branch: wt.value.branch,
      startedAt: new Date(nowMs).toISOString(),
      startedEpochSec: Math.floor(nowMs / 1000),
    });
  }

  async pollJob(job: SpawnedJob): Promise<JobPollResult> {
    const handle = this.handles.get(job.issue);
    if (!handle) return { state: "exited", exitCode: 1, logTail: "worker handle missing" };
    if (!handle.exited) return { state: "running" };
    this.handles.delete(job.issue);
    const tail = existsSync(handle.logPath)
      ? readFileSync(handle.logPath, "utf8").split("\n").slice(-50).join("\n")
      : "";
    return { state: "exited", exitCode: handle.exitCode, logTail: tail };
  }

  async killJob(job: SpawnedJob): Promise<void> {
    const handle = this.handles.get(job.issue);
    if (handle && !handle.exited) handle.proc.kill("SIGTERM");
    this.handles.delete(job.issue);
  }

  async cleanupWorktree(worktree: string, branch: string): Promise<void> {
    if (existsSync(worktree)) {
      await runOrFail(this.runner, {
        argv: ["git", "worktree", "remove", "--force", worktree],
        cwd: this.cwd,
        timeoutMs: 15_000,
      });
    }
    await runOrFail(this.runner, {
      argv: ["git", "branch", "-D", branch],
      cwd: this.cwd,
      timeoutMs: 10_000,
    });
  }
}
