/** Pure per-model ROI, cost-to-merged-value, and risk attribution domain (`shipwright roi`, F1). */
import { spendEvents } from "../../../shared/kernel/run-history";
import type { DoraEvent } from "./dora";

export interface ModelRoiRow {
  readonly model: string;
  readonly runs: number;
  readonly merged: number;
  readonly failed: number;
  readonly reworkCount: number;
  readonly firstPassMergeRatePct: number;
  readonly reworkRatePct: number;
  readonly totalCostUsd: number;
  readonly costPerMergedPrUsd: number | null;
  readonly avgMutationKillPct: number | null;
  /** `null` when no finished run names this model: spend alone says nothing about its risk. */
  readonly riskGrade: "A" | "B" | "C" | "D" | "F" | null;
}

export interface ModelRoiReport {
  readonly schema: 1;
  readonly windowDays: number;
  readonly generatedAt: string;
  readonly totalRuns: number;
  readonly totalMerged: number;
  readonly totalCostUsd: number;
  readonly blendedCostPerMergedPrUsd: number | null;
  readonly models: readonly ModelRoiRow[];
  readonly recommendations: readonly string[];
}

export interface RoiArgs {
  readonly days: number;
  readonly json: boolean;
  readonly help: boolean;
  /** Set when `--days` / `--period` is missing its value or is not a whole number of 1 or more. */
  readonly error?: string;
}

/** A whole number of 1 or more, spelled in plain digits; `undefined` for anything else. */
function parseWholeDays(raw: string | undefined): number | undefined {
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

export function parseRoiArgs(args: readonly string[]): RoiArgs {
  let days = 30;
  let json = false;
  let help = false;
  let error: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--help" || a === "-h" || a === "help") help = true;
    else if (a === "--json") json = true;
    else if (a === "--days" || a === "--period") {
      const raw = args[++i];
      const parsed = parseWholeDays(raw);
      if (parsed !== undefined) days = parsed;
      else {
        error ??=
          raw === undefined
            ? `roi: ${a} needs a value: a whole number of days, 1 or more`
            : `roi: invalid value for ${a}: "${raw}" (expected a whole number of days, 1 or more)`;
      }
    }
  }
  return error === undefined ? { days, json, help } : { days, json, help, error };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function classifyModelRiskGrade(
  firstPassPct: number,
  reworkPct: number,
  avgMutationPct: number | null,
): NonNullable<ModelRoiRow["riskGrade"]> {
  const mutOk = avgMutationPct === null || avgMutationPct >= 70;
  if (firstPassPct >= 85 && reworkPct <= 10 && mutOk) return "A";
  if (firstPassPct >= 75 && reworkPct <= 20) return "B";
  if (firstPassPct >= 60 && reworkPct <= 35) return "C";
  if (firstPassPct >= 40) return "D";
  return "F";
}

interface ModelBucket {
  runs: number;
  merged: number;
  failed: number;
  rework: number;
  costUsd: number;
  mutationSum: number;
  mutationCount: number;
}

function emptyBucket(): ModelBucket {
  return { runs: 0, merged: 0, failed: 0, rework: 0, costUsd: 0, mutationSum: 0, mutationCount: 0 };
}

function accumulateModelBuckets(
  events: readonly DoraEvent[],
  cutoffEpoch: number,
): Map<string, ModelBucket> {
  const buckets = new Map<string, ModelBucket>();
  const get = (name: string): ModelBucket => {
    let b = buckets.get(name);
    if (!b) {
      b = emptyBucket();
      buckets.set(name, b);
    }
    return b;
  };
  const recent = events.filter((ev) => ev.tsEpoch >= cutoffEpoch);
  const modelOf = (ev: DoraEvent) => ev.model?.trim() || "default";
  for (const ev of spendEvents(recent)) {
    get(modelOf(ev)).costUsd += ev.costUsd ?? ev.amountUsd ?? 0;
  }
  for (const ev of recent) {
    const model = modelOf(ev);
    if (ev.type === "pipeline.completed") {
      const b = get(model);
      b.runs++;
      // A run that ended well with its PR still open, or with none, has merged nothing.
      if (ev.outcome === "merged" || ev.result === "merged") b.merged++;
      else if (ev.result !== "success") b.failed++;
      if ((ev.selfHealCycles ?? 0) > 0 || (ev.iterationNum ?? 1) > 1) b.rework++;
    } else if (ev.type === "quality.mutation_run" && typeof ev.mutationScorePct === "number") {
      const b = get(model);
      b.mutationSum += ev.mutationScorePct;
      b.mutationCount++;
    }
  }
  return buckets;
}

function buildRecommendations(rows: readonly ModelRoiRow[]): string[] {
  const recs: string[] = [];
  const priced = rows.filter((r) => r.costPerMergedPrUsd !== null && r.merged >= 2);
  if (priced.length >= 2) {
    const sorted = [...priced].sort(
      (a, b) => (a.costPerMergedPrUsd ?? 0) - (b.costPerMergedPrUsd ?? 0),
    );
    const best = sorted[0];
    const priciest = sorted[sorted.length - 1];
    if (
      best &&
      priciest &&
      best.model !== priciest.model &&
      best.firstPassMergeRatePct >= 80 &&
      (priciest.costPerMergedPrUsd ?? 0) >= (best.costPerMergedPrUsd ?? 0) * 1.8
    ) {
      const mult = round1(
        (priciest.costPerMergedPrUsd ?? 1) / Math.max(0.01, best.costPerMergedPrUsd ?? 1),
      );
      recs.push(
        `Route routine stages from '${priciest.model}' ($${priciest.costPerMergedPrUsd}/PR) to '${best.model}' ($${best.costPerMergedPrUsd}/PR): ${best.firstPassMergeRatePct}% first-pass merge at ${mult}x lower cost.`,
      );
    }
  }
  for (const r of rows) {
    if (r.runs >= 3 && r.reworkRatePct > 30) {
      recs.push(
        `Model '${r.model}' has ${r.reworkRatePct}% rework rate — gate with 'shipwright spec-check' and 'shipwright mutate' before PR submission.`,
      );
    }
    if (r.avgMutationKillPct !== null && r.avgMutationKillPct < 70) {
      recs.push(
        `Model '${r.model}' averages ${r.avgMutationKillPct}% mutation kill score — enforce stronger test assertions.`,
      );
    }
  }
  return recs;
}

function bucketToRow(model: string, b: ModelBucket): ModelRoiRow {
  const firstPass = b.runs > 0 ? round1((b.merged / b.runs) * 100) : 0;
  const rework = b.runs > 0 ? round1((b.rework / b.runs) * 100) : 0;
  const avgMut = b.mutationCount > 0 ? round1(b.mutationSum / b.mutationCount) : null;
  return {
    model,
    runs: b.runs,
    merged: b.merged,
    failed: b.failed,
    reworkCount: b.rework,
    firstPassMergeRatePct: firstPass,
    reworkRatePct: rework,
    totalCostUsd: round2(b.costUsd),
    costPerMergedPrUsd: b.merged > 0 ? round2(b.costUsd / b.merged) : null,
    avgMutationKillPct: avgMut,
    riskGrade: b.runs > 0 ? classifyModelRiskGrade(firstPass, rework, avgMut) : null,
  };
}

export function computeModelRoi(
  events: readonly DoraEvent[],
  windowDays: number,
  nowEpoch: number,
  generatedAt: string,
): ModelRoiReport {
  const cutoff = nowEpoch - windowDays * 86_400;
  const buckets = accumulateModelBuckets(events, cutoff);
  const models = Array.from(buckets.entries())
    .sort((a, c) => c[1].runs - a[1].runs)
    .map(([model, b]) => bucketToRow(model, b));
  const totalRuns = models.reduce((s, r) => s + r.runs, 0);
  const totalMerged = models.reduce((s, r) => s + r.merged, 0);
  const totalCostUsd = round2(models.reduce((s, r) => s + r.totalCostUsd, 0));
  return {
    schema: 1,
    windowDays,
    generatedAt,
    totalRuns,
    totalMerged,
    totalCostUsd,
    blendedCostPerMergedPrUsd: totalMerged > 0 ? round2(totalCostUsd / totalMerged) : null,
    models,
    recommendations: buildRecommendations(models),
  };
}

export function renderModelRoiTable(report: ModelRoiReport): string {
  const blendedCost =
    report.blendedCostPerMergedPrUsd !== null
      ? `$${report.blendedCostPerMergedPrUsd.toFixed(2)}/merged PR`
      : "n/a";
  const lines = [
    "",
    `━━━ Shipwright Model ROI & Risk Attribution (${report.windowDays}d) ━━━`,
    `  Totals: ${report.totalRuns} runs · ${report.totalMerged} merged · $${report.totalCostUsd.toFixed(2)} spend · ${blendedCost}`,
    "",
    `  ${"MODEL".padEnd(16)} ${"RUNS".padStart(5)} ${"MERGE%".padStart(7)} ${"REWORK%".padStart(8)} ${"$/PR".padStart(8)} ${"MUT%".padStart(6)} GRADE`,
    "  ─────────────────────────────────────────────────────────────",
  ];
  for (const m of report.models) {
    const cpr = m.costPerMergedPrUsd !== null ? `$${m.costPerMergedPrUsd.toFixed(2)}` : "n/a";
    const mut = m.avgMutationKillPct !== null ? `${m.avgMutationKillPct}%` : "—";
    const merged = (m.runs > 0 ? `${m.firstPassMergeRatePct}%` : "—").padStart(7);
    const rework = (m.runs > 0 ? `${m.reworkRatePct}%` : "—").padStart(8);
    lines.push(
      `  ${m.model.padEnd(16)} ${String(m.runs).padStart(5)} ${merged} ${rework} ${cpr.padStart(8)} ${mut.padStart(6)}   ${m.riskGrade ?? "—"}`,
    );
  }
  if (report.recommendations.length > 0) {
    lines.push("", "  ROUTING & QUALITY RECOMMENDATIONS:");
    for (const r of report.recommendations) lines.push(`    ▸ ${r}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function renderRoiHelp(): string {
  return [
    "shipwright roi — Per-model cost-to-merged-PR ROI and risk attribution",
    "",
    "USAGE",
    "  shipwright roi [--days N] [--json]",
    "",
  ].join("\n");
}
