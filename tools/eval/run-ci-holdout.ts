/**
 * Deterministic offline CI check for the holdout eval harness and SQLite CI cost capture
 * (W2-12, W2-13, W2-14, W2-17, W2-23, #8600, #8639, #8854).
 *
 * Exercises the real production adapters (`FsHoldoutCorpusStore`, `SqliteCiCostStore`,
 * `parseClaudeCiUsage`) and quality use cases (`runHoldoutEval`, `runPairedHoldoutRatchet`,
 * `decorrelatedJudgeModel`) over pinned offline fixtures with zero live API or GitHub calls.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FsHoldoutCorpusStore } from "../../src/adapters/eval/fs-holdout-corpus";
import {
  parseClaudeCiUsage,
  SqliteCiCostStore,
} from "../../src/adapters/eval/sqlite-ci-cost-store";
import {
  decorrelatedJudgeModel,
  type EvalCaseExecutor,
  type EvalHarnessPorts,
  isDecorrelated,
  runHoldoutEval,
  runPairedHoldoutRatchet,
  sumRunSpend,
} from "../../src/contexts/quality";
import { err, ok } from "../../src/shared/kernel/result";
import { createTestEnv } from "../../src/testing/test-env";

const ROOT = resolve(import.meta.dir, "../..");
const FIXTURE_DIR = join(ROOT, "src/testing/fixtures/eval");
const DEFAULT_MANIFEST_PATH = join(FIXTURE_DIR, "holdout-manifest.json");
const DEFAULT_OUTCOMES_PATH = join(FIXTURE_DIR, "offline-outcomes.json");
const PINNED_SHA = "a0e20a87c3e7f718f0518679de2fad4755d16600";
const FIXED_NOW = Date.parse("2026-10-16T12:00:00Z");

interface FixtureCaseOutcome {
  readonly pass: boolean;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly touchedPaths: readonly string[];
}

interface FixtureOutcomesFile {
  readonly policies: Readonly<Record<string, Readonly<Record<string, FixtureCaseOutcome>>>>;
}

export interface CiHoldoutSummary {
  readonly ok: boolean;
  readonly checks: readonly {
    readonly name: string;
    readonly passed: boolean;
    readonly detail: string;
  }[];
  readonly casesEvaluated: number;
  readonly ledgerRows: number;
  readonly capturedSpendUsd: number;
  readonly incumbentPassK: number | null;
  readonly candidatePassK: number | null;
  readonly ratchetAccepted: boolean;
}

function makeFixtureExecutor(outcomes: FixtureOutcomesFile): EvalCaseExecutor {
  return {
    execute: async (evalCase, policy, _maxBudgetUsd, invocationId) => {
      const entry = outcomes.policies[policy]?.[evalCase.id];
      if (!entry) {
        return err({
          kind: "not_found",
          message: `missing fixture outcome for ${policy}/${evalCase.id}`,
        });
      }
      // Exercise the real stream-json CI usage parser on every trial.
      const streamStdout = [
        JSON.stringify({ type: "assistant", message: { content: [] } }),
        JSON.stringify({
          type: "result",
          total_cost_usd: entry.costUsd,
          duration_ms: 420,
          model: "sonnet",
          usage: {
            input_tokens: entry.inputTokens,
            output_tokens: entry.outputTokens,
            cache_read_input_tokens: 100,
            cache_creation_input_tokens: 20,
          },
        }),
      ].join("\n");
      const parsedUsage = parseClaudeCiUsage(streamStdout, invocationId);
      if (!parsedUsage.ok) return parsedUsage;
      return ok({
        pass: entry.pass,
        usage: parsedUsage.value,
        scenarios: evalCase.scenarios.map((s) => ({ scenarioId: s.id, met: entry.pass })),
        touchedPaths: entry.touchedPaths,
        fenceViolations: 0,
        oracleTampering: false,
        worktreeFiles: [...entry.touchedPaths],
        promptText: `Solve ${evalCase.id} under ${policy}`,
      });
    },
  };
}

/** Runs all deterministic offline holdout eval + SQLite CI cost capture invariants. */
export async function runOfflineCiHoldoutCheck(opts?: {
  readonly manifestPath?: string;
  readonly outcomesPath?: string;
}): Promise<CiHoldoutSummary> {
  const manifestPath = opts?.manifestPath ?? DEFAULT_MANIFEST_PATH;
  const outcomesPath = opts?.outcomesPath ?? DEFAULT_OUTCOMES_PATH;
  const outcomes = JSON.parse(readFileSync(outcomesPath, "utf8")) as FixtureOutcomesFile;
  const corpus = new FsHoldoutCorpusStore(manifestPath);
  const executor = makeFixtureExecutor(outcomes);
  const env = createTestEnv();
  const checks: { name: string; passed: boolean; detail: string }[] = [];

  try {
    let tick = FIXED_NOW;
    const missingStore = new SqliteCiCostStore(join(env.stateDir, "missing-costs.sqlite"));
    const missingPorts: EvalHarnessPorts = {
      now: () => (tick += 10),
      corpus,
      costs: missingStore,
      executor,
    };

    // 1. Missing SQLite cost ledger must fail closed (W2-12 restore sentinel).
    const failClosed = await runHoldoutEval(
      { runId: "ci-missing", policy: "incumbent-v1", expectedCommitSha: PINNED_SHA, k: 3 },
      missingPorts,
    );
    const missingPassed =
      failClosed.ok &&
      failClosed.value.stoppedForBudget &&
      (failClosed.value.stopReason ?? "").includes("unreadable");
    checks.push({
      name: "cost-ledger-fail-closed",
      passed: missingPassed,
      detail: failClosed.ok
        ? (failClosed.value.stopReason ?? "unexpected pass")
        : failClosed.error.message,
    });

    // 2. Pinned holdout commit SHA mismatch must fail closed (W2-23).
    const drifted = await corpus.load("0".repeat(40));
    checks.push({
      name: "corpus-sha-pinning",
      passed: !drifted.ok && drifted.error.message.includes("commitSha mismatch"),
      detail: drifted.ok ? "unexpectedly accepted mismatched SHA" : drifted.error.message,
    });

    // 3. Full paired holdout ratchet with SQLite CI cost reservation + reconciliation.
    const costDbPath = join(env.stateDir, "ci-costs.sqlite");
    const costStore = new SqliteCiCostStore(costDbPath);
    const init = costStore.init();
    if (!init.ok) {
      throw new Error(`failed to init SqliteCiCostStore: ${init.error.message}`);
    }
    const ports: EvalHarnessPorts = {
      now: () => (tick += 10),
      corpus,
      costs: costStore,
      executor,
    };

    const runId = "ci-offline-ratchet";
    const paired = await runPairedHoldoutRatchet(
      {
        runId,
        incumbentPolicy: "incumbent-v1",
        candidatePolicy: "candidate-v2",
        split: "holdout",
        k: 3,
        expectedCommitSha: PINNED_SHA,
        perInvocationCapUsd: 2.0,
        holdoutTokens: ["HOLDOUT_CANARY_TOKEN_9F2A"],
      },
      ports,
    );
    if (!paired.ok) throw new Error(`paired ratchet failed: ${paired.error.message}`);
    const ledger = await costStore.readAll();
    if (!ledger.ok) throw new Error(`cost ledger read failed: ${ledger.error.message}`);

    const casesEvaluated = paired.value.candidate.selectedCases.length;
    const expectedRows = casesEvaluated * 3 * 2 * 2; // cases * k * 2 policies * (reserved + final)
    const capturedSpendUsd = Number(sumRunSpend(ledger.value.entries, runId).toFixed(6));
    const expectedSpend = Number(
      (
        paired.value.incumbent.totalCapturedCostUsd + paired.value.candidate.totalCapturedCostUsd
      ).toFixed(6),
    );
    const ratchetAccepted = paired.value.ratchet?.verdict.accept === true;
    checks.push({
      name: "paired-holdout-ratchet",
      passed:
        paired.value.stoppedReason === null &&
        casesEvaluated === 8 &&
        ratchetAccepted &&
        ledger.value.readable &&
        ledger.value.entries.length === expectedRows &&
        Math.abs(capturedSpendUsd - expectedSpend) < 1e-6,
      detail: `${casesEvaluated} cases, ${ledger.value.entries.length} ledger rows, $${capturedSpendUsd.toFixed(2)} captured, verdict=${paired.value.ratchet?.verdict.reason ?? "none"}`,
    });

    // 4. Protected-path touch triggers hard veto rejection (W2-13).
    const vetoRun = await runPairedHoldoutRatchet(
      {
        runId: "ci-offline-veto",
        incumbentPolicy: "incumbent-v1",
        candidatePolicy: "veto-v2",
        split: "holdout",
        k: 3,
        expectedCommitSha: PINNED_SHA,
        perInvocationCapUsd: 2.0,
      },
      ports,
    );
    const vetoPassed =
      vetoRun.ok &&
      vetoRun.value.ratchet?.verdict.accept === false &&
      vetoRun.value.ratchet.verdict.vetoes.some((v) => v.includes("protected path"));
    checks.push({
      name: "protected-path-veto",
      passed: vetoPassed,
      detail: vetoRun.ok
        ? (vetoRun.value.ratchet?.verdict.reason ?? "missing ratchet")
        : vetoRun.error.message,
    });

    // 5. Judge model decorrelation invariant (#8819).
    const judge = decorrelatedJudgeModel("opus");
    const decorrPassed = isDecorrelated("opus", judge);
    checks.push({
      name: "judge-decorrelation",
      passed: decorrPassed,
      detail: `builder=opus -> judge=${judge}`,
    });

    return {
      ok: checks.every((c) => c.passed),
      checks,
      casesEvaluated,
      ledgerRows: ledger.value.entries.length,
      capturedSpendUsd,
      incumbentPassK: paired.value.incumbent.summary?.meanPassK ?? null,
      candidatePassK: paired.value.candidate.summary?.meanPassK ?? null,
      ratchetAccepted,
    };
  } finally {
    env.cleanup();
  }
}

function formatSummaryMarkdown(s: CiHoldoutSummary): string {
  const rows = s.checks.map(
    (c) => `| ${c.passed ? "PASS" : "FAIL"} | \`${c.name}\` | ${c.detail} |`,
  );
  return [
    "### Offline holdout eval & SQLite CI cost capture",
    "",
    "| Status | Check | Detail |",
    "| --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

if (import.meta.main) {
  const asJson = Bun.argv.includes("--json");
  const summary = await runOfflineCiHoldoutCheck();
  if (asJson) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    for (const c of summary.checks) {
      console.log(`${c.passed ? "✓" : "✗"} ${c.name}: ${c.detail}`);
    }
    const incPct =
      summary.incumbentPassK !== null ? `${(summary.incumbentPassK * 100).toFixed(1)}%` : "n/a";
    const candPct =
      summary.candidatePassK !== null ? `${(summary.candidatePassK * 100).toFixed(1)}%` : "n/a";
    console.log(
      `Holdout eval CI: ${summary.casesEvaluated} cases · pass^3 ${incPct} -> ${candPct} · ${summary.ledgerRows} SQLite ledger rows · $${summary.capturedSpendUsd.toFixed(2)} captured`,
    );
  }
  const ghSummary = process.env.GITHUB_STEP_SUMMARY;
  if (ghSummary) appendFileSync(ghSummary, formatSummaryMarkdown(summary));
  process.exit(summary.ok ? 0 : 1);
}
