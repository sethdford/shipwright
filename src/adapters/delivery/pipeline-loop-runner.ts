import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  PipelineBuildLoopOutput,
  PipelineBuildLoopRequest,
  PipelineLoopRunner,
} from "../../contexts/delivery";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { testEnv } from "../process/bash-command-runner";
import { runOrFail } from "../process/run-or-fail";

const LOOP_TIMEOUT_MS = 3_600_000;

/** Invokes `sw loop` with `--repo <scratchDir>` and F9-scrubbed env for the pipeline build stage. */
export class SubprocessPipelineLoopRunner implements PipelineLoopRunner {
  private readonly env: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
    private readonly scriptDir?: string,
  ) {
    this.env = testEnv(env);
  }

  private resolveSwBin(): string {
    if (this.scriptDir) {
      const local = join(this.scriptDir, "sw");
      if (existsSync(local)) return local;
    }
    return "sw";
  }

  async runBuildLoop(
    req: PipelineBuildLoopRequest,
  ): Promise<Result<PipelineBuildLoopOutput, AdapterError>> {
    const argv: string[] = [
      this.resolveSwBin(),
      "loop",
      req.goal,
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

    const r = await runOrFail(this.runner, {
      argv,
      cwd: req.repoDir,
      env: this.env,
      timeoutMs: LOOP_TIMEOUT_MS,
    });
    if (r.exitCode !== 0 || r.timedOut) {
      return err({
        kind: r.timedOut ? "transient" : "failed",
        message: (r.stderr || r.stdout || `sw loop exited with ${r.exitCode}`).trim(),
      });
    }
    return ok({ output: `${r.stdout}\n${r.stderr}`.trim() });
  }
}
