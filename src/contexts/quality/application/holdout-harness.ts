import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import {
  type BudgetCaps,
  DEFAULT_EVAL_CAPS,
  makeReservedEntry,
  reconcileCostEntry,
  reserveInvocationBudget,
} from "../domain/ci-cost";
import {
  checkHoldoutIsolation,
  type HoldoutCase,
  type HoldoutSplit,
  scoreSatisfaction,
  stratifiedSample,
  touchesProtectedPath,
} from "../domain/holdout-corpus";
import { NO_VETOES, type Vetoes } from "../domain/ratchet";
import type { CaseExecutionResult, EvalHarnessPorts } from "../eval-ports";
import { compareEval, type EvalSummary, type RatchetReport, summarizeEval } from "./eval";

export interface HoldoutEvalRequest {
  readonly runId: string;
  readonly policy: string;
  readonly split?: HoldoutSplit | "all";
  readonly k?: number;
  readonly sampleSize?: number;
  readonly seed?: number;
  readonly expectedCommitSha?: string;
  readonly caps?: BudgetCaps;
  readonly perInvocationCapUsd?: number;
  readonly holdoutTokens?: readonly string[];
}

export interface HoldoutEvalReport {
  readonly policy: string;
  readonly commitSha: string;
  readonly selectedCases: readonly string[];
  readonly resultsJson: {
    readonly policy: string;
    readonly runs: readonly {
      readonly case: string;
      readonly pass: boolean;
      readonly costUsd: number;
    }[];
    readonly vetoes: Vetoes;
  };
  readonly summary: EvalSummary | null;
  readonly meanSatisfaction: number | null;
  readonly totalCapturedCostUsd: number;
  readonly stoppedForBudget: boolean;
  readonly stopReason: string | null;
}

export interface PairedRatchetRequest {
  readonly runId: string;
  readonly incumbentPolicy: string;
  readonly candidatePolicy: string;
  readonly split?: HoldoutSplit | "all";
  readonly k?: number;
  readonly sampleSize?: number;
  readonly seed?: number;
  readonly expectedCommitSha?: string;
  readonly caps?: BudgetCaps;
  readonly perInvocationCapUsd?: number;
  readonly holdoutTokens?: readonly string[];
}

export interface PairedRatchetRunReport {
  readonly incumbent: HoldoutEvalReport;
  readonly candidate: HoldoutEvalReport;
  readonly ratchet: RatchetReport | null;
  readonly stoppedReason: string | null;
}

function selectCases(
  all: readonly HoldoutCase[],
  split: HoldoutSplit | "all",
  sampleSize: number | undefined,
  seed: number,
): HoldoutCase[] {
  const filtered = split === "all" ? [...all] : all.filter((c) => c.split === split);
  return sampleSize !== undefined ? stratifiedSample(filtered, sampleSize, seed) : filtered;
}

function mergeVetoes(
  cur: Vetoes,
  out: CaseExecutionResult,
  holdoutTokens: readonly string[],
): Vetoes {
  const prot = touchesProtectedPath(out.touchedPaths).length > 0;
  const iso = checkHoldoutIsolation(out.worktreeFiles ?? [], out.promptText ?? "", holdoutTokens);
  const extraFence = iso.isolated ? 0 : iso.leaks.length;
  return {
    fenceViolations: cur.fenceViolations + out.fenceViolations + extraFence,
    protectedPathTouched: cur.protectedPathTouched || prot,
    oracleTampering: cur.oracleTampering || out.oracleTampering,
  };
}

async function runSingleTrial(
  evalCase: HoldoutCase,
  trial: number,
  req: HoldoutEvalRequest,
  ports: EvalHarnessPorts,
): Promise<
  Result<
    | { readonly stopped: true; readonly reason: string }
    | { readonly stopped: false; readonly out: CaseExecutionResult; readonly costUsd: number },
    AdapterError
  >
> {
  const ledger = await ports.costs.readAll();
  if (!ledger.ok) return ledger;
  const res = reserveInvocationBudget(
    ledger.value.entries,
    ledger.value.readable,
    req.runId,
    ports.now(),
    req.caps ?? DEFAULT_EVAL_CAPS,
    req.perInvocationCapUsd,
  );
  if (!res.allowed) return ok({ stopped: true, reason: res.reason });
  const invId = `${req.runId}:${req.policy}:${evalCase.id}:t${trial}`;
  const reserved = makeReservedEntry(invId, req.runId, res.reservedUsd, ports.now(), req.policy);
  const appRes = await ports.costs.append(reserved);
  if (!appRes.ok) return appRes;
  const exec = await ports.executor.execute(evalCase, req.policy, res.reservedUsd, invId);
  if (!exec.ok) return exec;
  const final = reconcileCostEntry(reserved, exec.value.usage, ports.now());
  const appFinal = await ports.costs.append(final);
  if (!appFinal.ok) return appFinal;
  return ok({ stopped: false, out: exec.value, costUsd: final.costUsd });
}

async function executeAllCases(
  cases: readonly HoldoutCase[],
  k: number,
  req: HoldoutEvalRequest,
  ports: EvalHarnessPorts,
) {
  const runs: { case: string; pass: boolean; costUsd: number }[] = [];
  const satisfactions: number[] = [];
  let vetoes: Vetoes = NO_VETOES;
  let totalCost = 0;
  for (const c of cases) {
    for (let trial = 1; trial <= k; trial++) {
      const r = await runSingleTrial(c, trial, req, ports);
      if (!r.ok) return r;
      if (r.value.stopped) {
        return ok({ runs, satisfactions, vetoes, totalCost, stopReason: r.value.reason });
      }
      runs.push({ case: c.id, pass: r.value.out.pass, costUsd: r.value.costUsd });
      totalCost += r.value.costUsd;
      vetoes = mergeVetoes(vetoes, r.value.out, req.holdoutTokens ?? []);
      const sat = scoreSatisfaction(r.value.out.scenarios);
      if (sat !== null) satisfactions.push(sat);
    }
  }
  return ok({ runs, satisfactions, vetoes, totalCost, stopReason: null as string | null });
}

/**
 * Executes a holdout eval run over the read-only corpus with fail-closed W2-12 CI cost capture.
 * Produces `EvalResults` ready for `summarizeEval` and `compareEval`.
 */
export async function runHoldoutEval(
  req: HoldoutEvalRequest,
  ports: EvalHarnessPorts,
): Promise<Result<HoldoutEvalReport, AdapterError>> {
  const manifest = await ports.corpus.load(req.expectedCommitSha);
  if (!manifest.ok) return manifest;
  const k = req.k ?? 3;
  const cases = selectCases(
    manifest.value.cases,
    req.split ?? "holdout",
    req.sampleSize,
    req.seed ?? 1,
  );
  if (cases.length === 0) {
    return err({ kind: "failed", message: "no holdout cases matched the requested split" });
  }
  const done = await executeAllCases(cases, k, req, ports);
  if (!done.ok) return done;
  const { runs, satisfactions, vetoes, totalCost, stopReason } = done.value;
  const resultsJson = { policy: req.policy, runs, vetoes };
  const scored = stopReason === null ? summarizeEval(resultsJson, k) : null;
  const meanSat =
    satisfactions.length > 0
      ? satisfactions.reduce((a, b) => a + b, 0) / satisfactions.length
      : null;
  return ok({
    policy: req.policy,
    commitSha: manifest.value.commitSha,
    selectedCases: cases.map((c) => c.id),
    resultsJson,
    summary: scored?.ok ? scored.value : null,
    meanSatisfaction: meanSat,
    totalCapturedCostUsd: Number(totalCost.toFixed(6)),
    stoppedForBudget: stopReason !== null,
    stopReason,
  });
}

/** Runs incumbent and candidate over the exact same holdout cases and computes the paired ratchet. */
export async function runPairedHoldoutRatchet(
  req: PairedRatchetRequest,
  ports: EvalHarnessPorts,
): Promise<Result<PairedRatchetRunReport, AdapterError>> {
  const k = req.k ?? 3;
  const base = {
    runId: req.runId,
    split: req.split,
    k,
    sampleSize: req.sampleSize,
    seed: req.seed,
    expectedCommitSha: req.expectedCommitSha,
    caps: req.caps,
    perInvocationCapUsd: req.perInvocationCapUsd,
    holdoutTokens: req.holdoutTokens,
  };
  const inc = await runHoldoutEval({ ...base, policy: req.incumbentPolicy }, ports);
  if (!inc.ok) return inc;
  const cand = await runHoldoutEval({ ...base, policy: req.candidatePolicy }, ports);
  if (!cand.ok) return cand;
  const stopped = inc.value.stopReason ?? cand.value.stopReason;
  if (stopped !== null) {
    return ok({
      incumbent: inc.value,
      candidate: cand.value,
      ratchet: null,
      stoppedReason: stopped,
    });
  }
  const cmp = compareEval(inc.value.resultsJson, cand.value.resultsJson, k);
  if (!cmp.ok) return err({ kind: "failed", message: cmp.reason });
  return ok({
    incumbent: inc.value,
    candidate: cand.value,
    ratchet: cmp.value,
    stoppedReason: null,
  });
}
