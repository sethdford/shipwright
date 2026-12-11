import { existsSync } from "node:fs";
import { join } from "node:path";
import type { FixPorts, FixRepoRunOutcome, FixRepoRunSpec } from "../../contexts/orchestration";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { runOrFail } from "../process/run-or-fail";
import { FsOrchestrationStore } from "./fs-text-store";

async function detectBaseBranch(runner: ProcessRunner, repoPath: string): Promise<string> {
  const res = await runOrFail(runner, {
    argv: ["git", "symbolic-ref", "refs/remotes/origin/HEAD"],
    cwd: repoPath,
    timeoutMs: 10_000,
  });
  if (res.exitCode !== 0) return "main";
  const cleaned = res.stdout.trim().replace(/^refs\/remotes\/origin\//, "");
  return cleaned || "main";
}

async function runRepoFixWithRunner(
  runner: ProcessRunner,
  scriptDir: string,
  spec: FixRepoRunSpec,
): Promise<FixRepoRunOutcome> {
  const base = await detectBaseBranch(runner, spec.repoPath);
  const coOrigin = await runOrFail(runner, {
    argv: ["git", "checkout", "-b", spec.branchName, `origin/${base}`],
    cwd: spec.repoPath,
    timeoutMs: 15_000,
  });
  if (coOrigin.exitCode !== 0) {
    await runOrFail(runner, {
      argv: ["git", "checkout", "-b", spec.branchName, base],
      cwd: spec.repoPath,
      timeoutMs: 15_000,
    });
  }
  const localPipeline = join(scriptDir, "sw-pipeline.sh");
  const pipelineBin = existsSync(localPipeline) ? localPipeline : "sw-pipeline.sh";
  const argv = [
    pipelineBin,
    "start",
    "--goal",
    spec.goal,
    "--pipeline",
    spec.template,
    "--skip-gates",
  ];
  if (spec.model) argv.push("--model", spec.model);
  if (spec.effort) argv.push("--effort", spec.effort);
  if (spec.fallbackModel) argv.push("--fallback-model", spec.fallbackModel);
  const res = await runOrFail(runner, { argv, cwd: spec.repoPath, timeoutMs: 600_000 });
  return { exitCode: res.exitCode, output: `${res.stdout}${res.stderr}` };
}

export function buildFixPorts(
  env: Readonly<Record<string, string | undefined>>,
  repoRoot: string,
  durability: Durability,
): FixPorts {
  const paths = resolvePaths(env);
  const legacyDir = join(paths.home, ".shipwright");
  const scriptDir = join(repoRoot, "scripts");
  const runner = new BunProcessRunner();
  return {
    durability,
    fs: new FsOrchestrationStore(paths.home),
    runner: { runRepoFix: (spec) => runRepoFixWithRunner(runner, scriptDir, spec) },
    now: () => Date.now(),
    fixDir: legacyDir,
    eventsPath: env.EVENTS_FILE || join(legacyDir, "events.jsonl"),
  };
}
