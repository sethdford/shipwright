import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  PipelineBuildLoopOutput,
  PipelineBuildLoopRequest,
  PipelineLoopRunner,
} from "../../contexts/delivery";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { testEnv } from "../process/bash-command-runner";
import { runOrFail } from "../process/run-or-fail";

// 2 h: one agent iteration may take up to 30 min, and the CI pipeline job allows 180 min in all.
// The old 20 min default killed healthy builds mid-loop (first CI run of the TS pipeline, #9060).
const DEFAULT_LOOP_TIMEOUT_MS = 7_200_000;

export function resolveLoopTimeoutMs(env: Readonly<Record<string, string | undefined>>): number {
  const raw = Number(env.SW_BUILD_LOOP_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 5_000 ? raw : DEFAULT_LOOP_TIMEOUT_MS;
}

/** Invokes `sw loop` with `--repo <scratchDir>` and F9-scrubbed env for the pipeline build stage. */
export class SubprocessPipelineLoopRunner implements PipelineLoopRunner {
  private readonly env: Readonly<Record<string, string>>;
  private readonly timeoutMs: number;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
    private readonly scriptDir?: string,
  ) {
    const clean = testEnv(env);
    if (scriptDir) {
      const binDir = join(dirname(scriptDir), "node_modules", ".bin");
      if (existsSync(binDir)) {
        clean.PATH = clean.PATH ? `${binDir}:${clean.PATH}` : binDir;
      }
    }
    for (const k of ["PROGRESS_LAST_FILE", "PROGRESS_MARKER_FILE", "GITHUB_RUN_ID"] as const) {
      if (env[k]) clean[k] = env[k];
    }
    this.env = clean;
    this.timeoutMs = resolveLoopTimeoutMs(env);
  }

  private resolveSwBin(): string {
    if (this.scriptDir) {
      const local = join(this.scriptDir, "sw");
      if (existsSync(local)) return local;
    }
    return "sw";
  }

  private buildLoopArgv(req: PipelineBuildLoopRequest, goalFile: string): string[] {
    const argv = [
      this.resolveSwBin(),
      "loop",
      "--goal-file",
      goalFile,
      "--repo",
      req.repoDir,
      "--max-iterations",
      String(req.maxIterations),
    ];
    if (req.testCmd) argv.push("--test-cmd", req.testCmd);
    if (req.fastTestCmd) argv.push("--fast-test-cmd", req.fastTestCmd);
    if (req.model) argv.push("--model", req.model);
    if (req.effort) argv.push("--effort", req.effort);
    if (req.dodPath) argv.push("--definition-of-done", req.dodPath);
    if (req.local) argv.push("--local");
    if (req.auditAgent) argv.push("--audit-agent", "--session-continuity");
    return argv;
  }

  async runBuildLoop(
    req: PipelineBuildLoopRequest,
  ): Promise<Result<PipelineBuildLoopOutput, AdapterError>> {
    // The goal (issue text) goes in a file beside the clone, not in argv: a test that matches
    // command lines (pgrep -f, pkill -f) would otherwise match, and could kill, the loop (#8711).
    const goalFile = join(dirname(req.repoDir), "build-goal.md");
    writeFileSync(goalFile, `${req.goal}\n`, { mode: 0o600 });
    const argv = this.buildLoopArgv(req, goalFile);
    const timeoutMs =
      req.maxMinutes && req.maxMinutes > 0
        ? Math.min(this.timeoutMs, req.maxMinutes * 60_000)
        : this.timeoutMs;
    // Stream the loop's lines to stderr as they come: buffered, a long build showed nothing in
    // the job log until it ended, and a watchdog cancel left no trace of what it did (#4566).
    const onOutput = (chunk: string) => void process.stderr.write(chunk);
    const env = { ...this.env, SW_TG_LOCKED_TESTS: (req.lockedTests ?? []).join("\n") };
    const r = await runOrFail(this.runner, { argv, cwd: req.repoDir, env, timeoutMs, onOutput });
    if (r.exitCode !== 0 || r.timedOut) {
      const reason = r.timedOut
        ? `sw loop timed out after ${Math.round(timeoutMs / 1000)}s`
        : (r.stderr || r.stdout || `sw loop exited with ${r.exitCode}`).trim();
      return err({ kind: r.timedOut ? "transient" : "failed", message: reason });
    }
    return ok({ output: `${r.stdout}\n${r.stderr}`.trim() });
  }
}
