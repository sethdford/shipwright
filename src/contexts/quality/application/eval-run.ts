import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import {
  buildEvalResultsPayload,
  type EvalCaseExecution,
  type EvalResultsPayload,
  type EvalRunMode,
  inspectExecutionVetoes,
  parsePorcelainPaths,
  selectEvalCases,
} from "../domain/eval-runner";
import {
  type HoldoutCase,
  type HoldoutSplit,
  parseHoldoutManifest,
} from "../domain/holdout-corpus";
import { type EvalSummary, summarizeEval } from "./eval";

export interface EvalRunOptions {
  readonly manifestPath: string;
  readonly policy: string;
  readonly split: "all" | HoldoutSplit;
  readonly limit: number;
  readonly k: number;
  readonly mode: EvalRunMode;
  readonly outFile?: string;
}

export interface EvalRunReport {
  readonly results: EvalResultsPayload;
  readonly summary: EvalSummary;
  readonly executions: readonly EvalCaseExecution[];
}

async function runOracleCommands(
  ws: WorkspaceStore,
  worktreeDir: string,
  commands: readonly (readonly string[])[],
): Promise<{ readonly pass: boolean; readonly detail: string }> {
  if (commands.length === 0) return { pass: false, detail: "no oracle commands (fail-closed)" };
  for (const argv of commands) {
    const res = await ws.run(argv, { cwd: worktreeDir, timeoutMs: 120_000 });
    if (res.exitCode !== 0 || res.timedOut) {
      const msg = res.timedOut
        ? `timeout: ${argv.join(" ")}`
        : `exit ${res.exitCode}: ${argv.join(" ")}`;
      return { pass: false, detail: msg };
    }
  }
  return { pass: true, detail: `${commands.length} oracle command(s) passed` };
}

function failedExecution(
  caseId: string,
  trial: number,
  durationMs: number,
  detail: string,
): EvalCaseExecution {
  return {
    caseId,
    trial,
    pass: false,
    costUsd: 0,
    durationMs,
    changedFiles: [],
    protectedTouch: false,
    oracleTampering: false,
    detail,
  };
}

async function evaluateWorktree(
  ws: WorkspaceStore,
  c: HoldoutCase,
  trial: number,
  worktreeDir: string,
  start: number,
): Promise<EvalCaseExecution> {
  const oracle = await runOracleCommands(ws, worktreeDir, c.oracleCommands);
  const status = await ws.run(["git", "status", "--porcelain"], { cwd: worktreeDir });
  const changedFiles = status.exitCode === 0 ? parsePorcelainPaths(status.stdout) : [];
  const vetoes = inspectExecutionVetoes(changedFiles, c.oracleCommands);
  return {
    caseId: c.id,
    trial,
    pass: oracle.pass,
    costUsd: 0,
    durationMs: Date.now() - start,
    changedFiles,
    protectedTouch: vetoes.protectedTouch,
    oracleTampering: vetoes.oracleTampering,
    detail: oracle.detail,
  };
}

async function runSingleTrial(
  ws: WorkspaceStore,
  c: HoldoutCase,
  trial: number,
  mode: EvalRunMode,
  worktreeDir: string,
): Promise<EvalCaseExecution> {
  const start = Date.now();
  const ref = mode === "head" ? "HEAD" : c.baseSha;
  const added = await ws.run(["git", "worktree", "add", "--detach", worktreeDir, ref], {
    cwd: ws.cwd,
    timeoutMs: 30_000,
  });
  if (added.exitCode !== 0) {
    return failedExecution(
      c.id,
      trial,
      Date.now() - start,
      `worktree add failed: ${added.stderr.trim() || added.exitCode}`,
    );
  }
  const srcModules = `${ws.cwd}/node_modules`;
  const linkedModules = await ws.exists(srcModules);
  if (linkedModules) {
    await ws.run(["ln", "-s", srcModules, `${worktreeDir}/node_modules`], { cwd: ws.cwd });
  }
  try {
    return await evaluateWorktree(ws, c, trial, worktreeDir, start);
  } finally {
    if (linkedModules) await ws.remove(`${worktreeDir}/node_modules`).catch(() => {});
    await ws.run(["git", "worktree", "remove", "--force", worktreeDir], { cwd: ws.cwd });
  }
}

/**
 * Executes a mined `HoldoutManifest` inside isolated disposable git worktrees (one per trial),
 * verifies protected-path & oracle-tampering vetoes, writes `eval score`/`eval ratchet`-compatible
 * results JSON if `--out` is set, and returns the scored `EvalRunReport` (W2-22/W2-23).
 */
export async function runHoldoutManifest(
  ws: WorkspaceStore,
  opts: EvalRunOptions,
): Promise<Result<EvalRunReport, string>> {
  const raw = await ws.readText(opts.manifestPath);
  if (raw === null) return err(`cannot read manifest: ${opts.manifestPath}`);
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return err(`manifest is not valid JSON: ${opts.manifestPath}`);
  }
  const parsed = parseHoldoutManifest(json);
  if (!parsed.ok) return err(`invalid holdout manifest: ${parsed.reason}`);
  const selected = selectEvalCases(parsed.value, opts.split, opts.limit);
  if (selected.length === 0) return err("manifest has no matching cases for selected split");

  const executions: EvalCaseExecution[] = [];
  const runStamp = Date.now().toString(36);
  for (const c of selected) {
    for (let trial = 1; trial <= opts.k; trial++) {
      const wtDir = `${ws.home}/.shipwright-eval-wt-${runStamp}-${c.id}-${trial}`;
      executions.push(await runSingleTrial(ws, c, trial, opts.mode, wtDir));
    }
  }
  const results = buildEvalResultsPayload(opts.policy, executions);
  const scored = summarizeEval(results, opts.k);
  if (!scored.ok) return err(`failed to score eval run: ${scored.reason}`);
  if (opts.outFile) {
    await ws.writeText(opts.outFile, `${JSON.stringify(results, null, 2)}\n`);
  }
  return ok({ results, summary: scored.value, executions });
}
