import type { PipelineBuildLoopRequest, PipelineLoopRunner } from "../../contexts/delivery";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { definedEnv } from "./git-loop-ops";

const LOOP_TIMEOUT_MS = 3_600_000;

/** Invokes `sw loop` with `--repo <scratchDir>` for the pipeline build stage. */
export class SubprocessPipelineLoopRunner implements PipelineLoopRunner {
  private readonly env: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
  ) {
    this.env = definedEnv(env);
  }

  async runBuildLoop(
    req: PipelineBuildLoopRequest,
  ): Promise<Result<{ readonly output: string }, AdapterError>> {
    const argv: string[] = [
      "sw",
      "loop",
      req.goal,
      "--repo",
      req.repoDir,
      "--max-iterations",
      String(req.maxIterations),
    ];
    if (req.testCmd) argv.push("--test-cmd", req.testCmd);
    if (req.model) argv.push("--model", req.model);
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
