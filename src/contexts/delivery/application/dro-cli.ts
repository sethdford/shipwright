/**
 * Shipwright v13.0 Pillar 6 (ADR-0038): F2 CLI handler for `shipwright canary dro`.
 *
 * Red-team hardened (C5):
 *  - Fails closed on empty/malformed numeric flags (`--samples ""`, `--samples 500,,500`, `NaN`).
 *  - Requires BOTH canary SLO safety (`!canary.rollback`), Z3 drift certification (`PROVED_DRIFT_SAFE`),
 *    AND BATS budget approval (`bats.decision !== "DENY_TAIL_RISK"`).
 *  - Rejects non-zero Z3 exit codes or `(error ...)` lines in `runZ3DriftCert`.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import {
  compileDroDriftSmt2,
  evaluateDroBatsBudget,
  evaluateDroCanarySlo,
} from "../domain/dro-tailcvar";

export interface DroCliIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

const DEMO_LATENCIES_MS = [62, 74, 81, 88, 95, 102, 110, 118, 129, 145];
const DEMO_COSTS_USD = [0.18, 0.21, 0.24, 0.28, 0.31, 0.35, 0.42, 0.55];

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? (args[idx + 1] ?? "") : undefined;
}

function parseStrictNum(raw: string | undefined, fallback: number, name: string): number | string {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return `Flag ${name} cannot be empty.`;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : `Flag ${name} must be a finite number (got '${raw}').`;
}

function parseStrictNumList(raw: string, name: string): readonly number[] | string {
  if (raw.trim().length === 0) return `Flag ${name} cannot be empty.`;
  const parts = raw.split(",");
  const nums: number[] = [];
  for (const part of parts) {
    const t = part.trim();
    if (t.length === 0) return `Empty entry in ${name} '${raw}'.`;
    const n = Number(t);
    if (!Number.isFinite(n)) return `Non-numeric entry '${t}' in ${name}.`;
    nums.push(n);
  }
  return nums;
}

async function runZ3DriftCert(
  ws: WorkspaceStore | undefined,
  smt2: string | null,
): Promise<{ readonly status: "PROVED_DRIFT_SAFE" | "DRIFT_COUNTEREXAMPLE" | "NOT_RUN" }> {
  if (!ws || !smt2) return { status: "NOT_RUN" };
  const res = await ws.run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 }).catch(() => ({
    exitCode: 127,
    stdout: "",
    stderr: "z3 unavailable",
    timedOut: false,
  }));
  if (res.timedOut || res.exitCode !== 0 || /^[ \t]*\(error\b/im.test(res.stdout)) {
    return { status: "NOT_RUN" };
  }
  const line = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l === "sat" || l === "unsat");
  if (line === "unsat") return { status: "PROVED_DRIFT_SAFE" };
  if (line === "sat") return { status: "DRIFT_COUNTEREXAMPLE" };
  return { status: "NOT_RUN" };
}

async function bumpV13DroTelemetry(
  ws: WorkspaceStore | undefined,
  certified: boolean,
): Promise<void> {
  if (!ws?.home || !certified) return;
  const path = `${ws.home}/.shipwright/v13-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  let cur: Record<string, unknown> = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        cur = parsed as Record<string, unknown>;
      }
    } catch {
      cur = {};
    }
  }
  const prev = typeof cur.droBoundsCertified === "number" ? cur.droBoundsCertified : 0;
  cur.droBoundsCertified = prev + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

function costsFor(rawCosts: string | undefined, demo: boolean, rawSamples: string | undefined) {
  if (rawCosts === undefined) {
    if (demo && rawSamples === undefined) return DEMO_COSTS_USD;
    return null;
  }
  return parseStrictNumList(rawCosts, "--costs");
}

function parseDroCliParams(args: readonly string[]) {
  const demo = args.includes("--demo");
  const rawSamples = flagVal(args, "--samples");
  const rawCosts = flagVal(args, "--costs");
  if (rawSamples === undefined && !demo) return "pass --samples N,N,... or --demo.";
  const latencies =
    rawSamples === undefined ? DEMO_LATENCIES_MS : parseStrictNumList(rawSamples, "--samples");
  if (typeof latencies === "string") return latencies;
  const costs = costsFor(rawCosts, demo, rawSamples);
  if (typeof costs === "string") return costs;
  const limitMs = parseStrictNum(flagVal(args, "--limit"), 250, "--limit");
  if (typeof limitMs === "string") return limitMs;
  const alpha = parseStrictNum(flagVal(args, "--alpha"), 0.2, "--alpha");
  if (typeof alpha === "string") return alpha;
  const epsilon = parseStrictNum(flagVal(args, "--epsilon"), 10, "--epsilon");
  if (typeof epsilon === "string") return epsilon;
  const driftDelta = parseStrictNum(flagVal(args, "--drift"), 5, "--drift");
  if (typeof driftDelta === "string") return driftDelta;
  const budgetUsd = parseStrictNum(flagVal(args, "--budget"), 2.5, "--budget");
  if (typeof budgetUsd === "string") return budgetUsd;
  return { latencies, costs, limitMs, alpha, epsilon, driftDelta, budgetUsd };
}

export async function runCanaryDro(
  args: readonly string[],
  io: DroCliIO,
  ws?: WorkspaceStore,
): Promise<number> {
  const params = parseDroCliParams(args);
  if (typeof params === "string") {
    io.err(`✗ canary dro: ${params}`);
    return 2;
  }
  const canary = evaluateDroCanarySlo({
    sampleLatenciesMs: params.latencies,
    sloLimitMs: params.limitMs,
    alpha: params.alpha,
    epsilon: params.epsilon,
  });
  // Without --costs there is no spending history, so the budget is reported as not checked.
  const bats = params.costs
    ? evaluateDroBatsBudget({
        historicalCostsUsd: params.costs,
        remainingBudgetUsd: params.budgetUsd,
        alpha: params.alpha,
        epsilon: 0.05,
      })
    : { decision: "NOT_RUN" as const };
  const smt2 = compileDroDriftSmt2(canary.droTailLatencyMs, params.limitMs, params.driftDelta);
  const z3Drift = await runZ3DriftCert(ws, smt2);
  const passed =
    !canary.rollback &&
    bats.decision !== "DENY_TAIL_RISK" &&
    z3Drift.status === "PROVED_DRIFT_SAFE";
  await bumpV13DroTelemetry(ws, passed);
  const payload = { schema: "dro-cert-1", passed, canary, bats, z3Drift };
  io.out(
    args.includes("--json")
      ? JSON.stringify(payload, null, 2)
      : `canary dro [${wordFor(passed, "CERTIFIED", "ROLLBACK")}]: DRO-CVaR=${canary.droTailLatencyMs.toFixed(2)}ms <= ${params.limitMs}ms (z3=${z3Drift.status}), BATS=${bats.decision}`,
  );
  return passed ? 0 : 2;
}
