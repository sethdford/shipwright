import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { parsePipelineStateMarkdown } from "../../contexts/delivery";
import type {
  DaemonWorkerPort,
  JobPollResult,
  SpawnedJob,
  SpawnPipelineSpec,
  WaitingRun,
} from "../../contexts/orchestration";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { PREPARE_ENV } from "../env/prepare-checkout";
import { fetchBase, newestBase } from "../git/base-branch";
import { runOrFail } from "../process/run-or-fail";
import { daemonIssueLog, daemonWorktree } from "./daemon-worktree";
import { jobLifeMark } from "./job-life-mark";

const ATTEMPT_MARK = "\n══ Shipwright daemon, attempt ";

/** The part of an issue's log that its latest attempt wrote. */
const lastAttempt = (log: string): string => {
  const at = log.lastIndexOf(ATTEMPT_MARK);
  return at < 0 ? log : log.slice(log.indexOf("\n", at + 1) + 1);
};

interface Place {
  readonly worktree: string;
  readonly branch: string;
}

interface RunningHandle {
  readonly proc: ReturnType<typeof Bun.spawn>;
  readonly logPath: string;
  exited: boolean;
  exitCode: number;
  stopping: boolean;
}

function buildPipelineArgv(scriptDir: string, spec: SpawnPipelineSpec): string[] {
  const swBin = join(scriptDir, "sw");
  const entry = existsSync(swBin)
    ? [swBin, "pipeline"]
    : [process.execPath, join(scriptDir, "..", "src", "cli.ts"), "pipeline"];
  return [
    ...entry,
    spec.resume ? "resume" : "start",
    "--issue",
    String(spec.issue),
    "--pipeline",
    spec.template,
    ...(spec.baseBranch ? ["--base", spec.baseBranch] : []),
    ...(spec.skipGates ? ["--skip-gates"] : []),
    ...(spec.model ? ["--model", spec.model] : []),
    ...(spec.effortLevel ? ["--effort", spec.effortLevel] : []),
    ...(spec.fallbackModel ? ["--fallback-model", spec.fallbackModel] : []),
  ];
}

/** Where the pipeline in `worktree` waits for a person, from its own state file. */
function waitingIn(worktree: string): { readonly stage: string; readonly runId: string } | null {
  const file = join(worktree, ".claude", "pipeline-state.md");
  if (!existsSync(file)) return null;
  const state = parsePipelineStateMarkdown(readFileSync(file, "utf8"));
  const stage = state.currentStage ?? "";
  const waits = state.status === "waiting_approval" && /^[a-z_]+$/.test(stage);
  return waits ? { stage, runId: state.runId ?? "" } : null;
}

/** Spawns isolated git worktrees and `shipwright pipeline` child workers for `shipwright daemon`. */
export class ProcessDaemonWorker implements DaemonWorkerPort {
  private readonly handles = new Map<number, RunningHandle>();

  constructor(
    private readonly runner: ProcessRunner,
    private readonly cwd: string,
    private readonly scriptDir: string,
    private readonly stateDir: string,
    private readonly env: Readonly<Record<string, string | undefined>>,
    /** Set when daemons of several repositories share the state folder. */
    private readonly repo = "",
  ) {}

  async waitingRun(issue: number): Promise<WaitingRun | null> {
    const { worktree } = this.placeOf(issue);
    const waiting = waitingIn(worktree);
    return waiting ? { issue, worktree, ...waiting } : null;
  }

  /** Asks git, because daemons of other repositories keep their worktrees in the same folder. */
  async waitingRuns(): Promise<readonly WaitingRun[]> {
    const argv = ["git", "worktree", "list", "--porcelain"];
    const listed = await runOrFail(this.runner, { argv, cwd: this.cwd, timeoutMs: 15_000 });
    if (listed.exitCode !== 0) return [];
    const issues = [...listed.stdout.matchAll(/^worktree .*\/daemon-issue-(\d+)$/gm)];
    const runs = await Promise.all(issues.map((m) => this.waitingRun(Number(m[1]))));
    return runs.filter((r) => r !== null);
  }

  /** Nobody pulls on a daemon's machine: without this fetch every issue starts from old code. */
  private async upToDateBase(baseBranch: string): Promise<string> {
    const git = (args: readonly string[]) =>
      runOrFail(this.runner, { argv: ["git", ...args], cwd: this.cwd, timeoutMs: 60_000 });
    await fetchBase(git, baseBranch);
    return (await newestBase(git, baseBranch)) ?? baseBranch;
  }

  private placeOf(issue: number) {
    const worktree = daemonWorktree(this.stateDir, issue, this.repo);
    return { worktree, branch: `daemon/issue-${issue}` };
  }

  private async ensureWorktree(
    spec: SpawnPipelineSpec,
  ): Promise<Result<Place & { readonly fresh: boolean }, AdapterError>> {
    const { worktree, branch } = this.placeOf(spec.issue);
    if (spec.resume) {
      const gone = err<AdapterError>({ kind: "not_found", message: `${worktree} is gone` });
      return existsSync(worktree) ? ok({ worktree, branch, fresh: false }) : gone;
    }
    mkdirSync(dirname(worktree), { recursive: true });
    // Queued again instead of approved: start over, not on top of the run that was waiting.
    if (waitingIn(worktree)) await this.cleanupWorktree(worktree, branch);
    const fresh = !existsSync(worktree);
    if (fresh) {
      const from = await this.upToDateBase(spec.baseBranch);
      const wt = await runOrFail(this.runner, {
        argv: ["git", "worktree", "add", "--no-track", "-B", branch, worktree, from],
        cwd: this.cwd,
        timeoutMs: 30_000,
      });
      if (wt.exitCode !== 0) {
        return err({ kind: "failed", message: wt.stderr.trim() || "git worktree add failed" });
      }
    }
    return ok({ worktree, branch, fresh });
  }

  async spawnPipeline(spec: SpawnPipelineSpec): Promise<Result<SpawnedJob, AdapterError>> {
    const wt = await this.ensureWorktree(spec);
    if (!wt.ok) return wt;
    const logPath = daemonIssueLog(this.stateDir, spec.issue, this.repo);
    mkdirSync(dirname(logPath), { recursive: true });
    // Appended, so a retry keeps the log of the attempt it repeats. One handle for both streams:
    // opened twice, stdout and stderr write over each other.
    const log = openSync(logPath, "a");
    writeSync(log, `${ATTEMPT_MARK}${spec.retryAttempt + 1}, ${new Date().toISOString()}\n`);
    const proc = Bun.spawn(buildPipelineArgv(this.scriptDir, spec), {
      cwd: wt.value.worktree,
      env: {
        ...this.env,
        SHIPWRIGHT_STATE_DIR: this.stateDir,
        [PREPARE_ENV]: wt.value.fresh ? "full" : "restore",
      },
      stdout: log,
      stderr: log,
    });
    closeSync(log);
    const handle: RunningHandle = { proc, logPath, exited: false, exitCode: 0, stopping: false };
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
      ? lastAttempt(readFileSync(handle.logPath, "utf8")).split("\n").slice(-50).join("\n")
      : "";
    const waitingAt = waitingIn(job.worktree)?.stage;
    return {
      ...{ state: "exited", exitCode: handle.exitCode, logTail: tail },
      ...(waitingAt ? { waitingAt } : {}),
    };
  }

  async lifeMark(job: SpawnedJob): Promise<string | null> {
    return jobLifeMark(this.runner, job, this.handles.get(job.issue)?.logPath ?? "");
  }

  async killJob(job: SpawnedJob): Promise<void> {
    const handle = this.handles.get(job.issue);
    if (!handle || handle.exited) return;
    // The first signal lets the pipeline stop its own children; a second call means it hangs.
    handle.proc.kill(handle.stopping ? "SIGKILL" : "SIGTERM");
    handle.stopping = true;
  }

  async cleanupIssue(issue: number): Promise<void> {
    const { worktree, branch } = this.placeOf(issue);
    if (existsSync(worktree)) await this.cleanupWorktree(worktree, branch);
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
