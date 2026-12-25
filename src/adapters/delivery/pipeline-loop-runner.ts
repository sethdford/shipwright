import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  LOOP_ACCOUNT_REFUSED,
  objectionOf,
  type PipelineBuildLoopOutput,
  type PipelineBuildLoopRequest,
  type PipelineLoopRunner,
  parseLoopUsage,
  type StageFailure,
} from "../../contexts/delivery";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { usageLimitMarked } from "../../shared/kernel/usage-limit-line";
import { testEnv } from "../process/bash-command-runner";
import { runOrFail } from "../process/run-or-fail";
import { LESSON_REPO_ENV, LESSON_RUN_ENV } from "./run-lessons";

// 2 h: one agent iteration may take up to 30 min, and the CI pipeline job allows 180 min in all.
// The old 20 min default killed healthy builds mid-loop (first CI run of the TS pipeline, #9060).
const DEFAULT_LOOP_TIMEOUT_MS = 7_200_000;

export function resolveLoopTimeoutMs(env: Readonly<Record<string, string | undefined>>): number {
  const raw = Number(env.SW_BUILD_LOOP_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 5_000 ? raw : DEFAULT_LOOP_TIMEOUT_MS;
}

/** Lines `sw loop` prints once it has decided how it ends; nothing after them needs the agent. */
const LOOP_RESULT =
  /✓ LOOP_COMPLETE accepted|✓ ALREADY_DONE accepted|✗ Circuit breaker tripped|✗ Loop stopped: |✗ LOCKED_TEST_WRONG: |Max iterations \(\d+\) reached|LOOP BUDGET_EXHAUSTED/;
const LOOP_SUCCESS = /✓ LOOP_COMPLETE accepted|✓ ALREADY_DONE accepted/;

/**
 * Streams the loop's lines to stderr as they come (buffered, a long build showed nothing in the
 * job log until it ended), and stops the loop if it is still alive `graceMs` after printing its
 * result: in #4566 runs 4 and 5 it printed its result, then hung until the CI watchdog cancelled.
 */
export function watchForResult(graceMs: number) {
  const controller = new AbortController();
  let tail = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const onOutput = (chunk: string) => {
    process.stderr.write(chunk);
    if (timer) return;
    tail = (tail + chunk).slice(-4000);
    if (!LOOP_RESULT.test(tail)) return;
    timer = setTimeout(() => {
      stopped = true;
      controller.abort();
    }, graceMs);
  };
  return {
    onOutput,
    abort: controller.signal,
    stopped: () => stopped,
    dispose: () => clearTimeout(timer),
  };
}

const loopEnv = ({ lockedTests, lockFile, ...req }: PipelineBuildLoopRequest) => ({
  SW_TG_LOCKED_TESTS: (lockedTests ?? []).join("\n"),
  SW_LOOP_LOCK_FILE: lockFile ?? "",
  SW_COST_ISSUE: req.issueNumber ?? "",
  ...(req.lessonRun
    ? { [LESSON_RUN_ENV]: req.lessonRun.runId, [LESSON_REPO_ENV]: req.lessonRun.repoRoot }
    : {}),
});

type LoopRun = Awaited<ReturnType<typeof runOrFail>>;

/** Drops the periodic "… still running after N min" report and its indented lines: it is no error. */
function withoutStallReport(text: string): string {
  let inReport = false;
  return text
    .split("\n")
    .filter((line) => {
      if (line.startsWith("… still running after ")) inReport = true;
      else if (!inReport || !/^\s+\S/.test(line)) inReport = false;
      return !inReport;
    })
    .join("\n")
    .trim();
}

/**
 * The reason for a loop that exited non-zero without one of its own: a crash, a kill, an uncaught
 * exception. Names the exit code, the last output and what a person does next (#9320).
 */
function unexplainedExit(r: LoopRun): string {
  const last = withoutStallReport(r.stdout)
    .split("\n")
    .findLast((l) => l.trim() !== "")
    ?.trim()
    .slice(0, 200);
  const said = last ? `; last output: ${last}` : " before printing anything";
  return `sw loop exited with code ${r.exitCode} without saying why${said}. Read the build log for the cause, then re-run the build.`;
}

function loopFailure(r: LoopRun, timeoutMs: number): StageFailure {
  if (r.timedOut) {
    const message = `sw loop timed out after ${Math.round(timeoutMs / 1000)}s`;
    return { kind: "transient", message };
  }
  const lines = `${r.stdout}\n${r.stderr}`.split("\n");
  // The loop's own last "✗" line says why it stopped. The stall report also goes to stderr, so the
  // whole stderr used to name "… still running after 10 min" as the reason (#9205).
  const reason =
    lines.findLast((l) => l.startsWith("✗ "))?.slice(2) ??
    // Budget and iteration stops print no "✗" (#9277: the reason was the stall report again).
    lines.findLast((l) => /LOOP BUDGET_EXHAUSTED|^⚠ Max iterations/.test(l))?.replace(/^⚠ /, "");
  // Any other non-zero exit fell back to the whole stderr, so the stall report was the reason again.
  const message = (reason || withoutStallReport(r.stderr) || unexplainedExit(r)).trim();
  // Only a line of the loop's own counts: what the agent printed is indented behind "Agent:".
  const refused = lines.includes(LOOP_ACCOUNT_REFUSED);
  const limited = usageLimitMarked(lines.join("\n"));
  const objection = objectionOf(reason ?? "");
  return {
    kind: "failed",
    message: limited ?? message,
    ...(refused ? { agentFailure: "auth" } : {}),
    ...(limited ? { agentFailure: "usage_limit" } : {}),
    ...(objection ? { objection } : {}),
  };
}

/** Invokes `sw loop` with `--repo <scratchDir>` and F9-scrubbed env for the pipeline build stage. */
export class SubprocessPipelineLoopRunner implements PipelineLoopRunner {
  private readonly env: Readonly<Record<string, string>>;
  private readonly timeoutMs: number;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
    private readonly scriptDir?: string,
    private readonly exitGraceMs = 120_000,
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
    if (req.maxTurns) argv.push("--max-turns", String(req.maxTurns));
    if (req.model) argv.push("--model", req.model);
    if (req.fallbackModel) argv.push("--fallback-model", req.fallbackModel);
    if (req.effort) argv.push("--effort", req.effort);
    if (req.dodPath) argv.push("--definition-of-done", req.dodPath);
    if (req.local) argv.push("--local");
    if (req.maxCostUsd) argv.push("--max-cost", String(req.maxCostUsd));
    if (req.auditAgent) argv.push("--audit-agent", "--session-continuity");
    return argv;
  }

  async runBuildLoop(
    req: PipelineBuildLoopRequest,
  ): Promise<Result<PipelineBuildLoopOutput, StageFailure>> {
    // The goal (issue text) goes in a file beside the clone, not in argv: a test that matches
    // command lines (pgrep -f, pkill -f) would otherwise match, and could kill, the loop (#8711).
    const goalFile = join(dirname(req.repoDir), "build-goal.md");
    writeFileSync(goalFile, `${req.goal}\n`, { mode: 0o600 });
    const argv = this.buildLoopArgv(req, goalFile);
    const timeoutMs =
      req.maxMinutes && req.maxMinutes > 0
        ? Math.min(this.timeoutMs, req.maxMinutes * 60_000)
        : this.timeoutMs;
    const env = { ...this.env, ...loopEnv(req) };
    const watch = watchForResult(this.exitGraceMs);
    const r = await runOrFail(this.runner, {
      argv,
      cwd: req.repoDir,
      env,
      timeoutMs,
      onOutput: watch.onOutput,
      abort: watch.abort,
    });
    watch.dispose();
    const output = `${r.stdout}\n${r.stderr}`.trim();
    const usage = parseLoopUsage(r.stdout);
    if (watch.stopped()) {
      process.stderr.write(
        `  ⚠ sw loop printed its result but had not exited ${Math.round(this.exitGraceMs / 1000)}s later; stopped it (#4566)\n`,
      );
      if (LOOP_SUCCESS.test(r.stdout)) return ok({ output, ...usage });
    }
    if (r.exitCode !== 0 || r.timedOut) return err({ ...loopFailure(r, timeoutMs), usage });
    return ok({ output, ...usage });
  }
}
