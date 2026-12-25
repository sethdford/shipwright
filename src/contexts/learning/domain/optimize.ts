/**
 * Learning & self-tuning domain (`shipwright optimize` / `self-optimize`).
 * Pure domain (F1): no I/O or Node/Bun built-ins.
 */
import type { RunSummary } from "../../../shared/kernel/run-summary";

export interface OutcomeRecord {
  readonly ts: string;
  readonly issue: string;
  readonly template: string;
  readonly result: "success" | "failure";
  readonly labels: string;
  readonly model: string;
  readonly iterations: number;
  readonly cost: number;
  /** Unknown for a run that nobody scored. */
  readonly complexity?: number;
  readonly stages: readonly string[];
}

export interface TemplateWeightsPayload {
  readonly updated_at: string;
  readonly weights: Readonly<
    Record<
      string,
      { readonly weight: number; readonly success_rate: number; readonly runs: number }
    >
  >;
}

export interface IterationModelPayload {
  readonly updated_at: string;
  readonly [complexityBucket: string]: number | string;
}

export interface ContextEfficiencyReport {
  readonly status: "no_data" | "healthy" | "high_utilization" | "high_trim";
  readonly avgUtilizationPct: number;
  readonly avgTrimRatioPct: number;
  readonly samples: number;
  readonly recommendation: string;
}

export function renderOptimizeHelp(): string {
  return [
    "shipwright self-optimize — Learning & Self-Tuning System",
    "",
    "USAGE:",
    "  shipwright optimize <command> [args]",
    "",
    "COMMANDS:",
    "  analyze-outcome <state-file>   Analyze a completed pipeline outcome",
    "  tune                           Run full optimization analysis",
    "  report                         Show optimization report (last 7 days)",
    "  quality-index                  Show quality trend (last 10 snapshots)",
    "  context-efficiency             Analyze context budget usage and recommend tuning",
    "  help                           Show this help",
  ].join("\n");
}

export function parsePipelineStateOutcome(text: string, nowIso: string): OutcomeRecord {
  const get = (key: string, fallback: string) =>
    new RegExp(`^${key}:\\s*(.+)$`, "m").exec(text)?.[1]?.trim() ?? fallback;
  const issue = get("issue", "unknown").replace(/^#/, "");
  const template = get("template", "standard");
  const rawStatus = get("status", "success").toLowerCase();
  const result = rawStatus === "success" || rawStatus === "completed" ? "success" : "failure";
  const iterations = Math.max(1, Number.parseInt(get("iterations", "1"), 10) || 1);
  const cost = Number.parseFloat(get("cost", "0").replace(/^\$/, "")) || 0;
  const complexity = Math.max(1, Number.parseInt(get("complexity", "5"), 10) || 5);
  const model = get("model", "sonnet");
  const labels = get("labels", "");
  const stages: string[] = [];
  for (const m of text.matchAll(/^\s{2}([a-z0-9_-]+):\s*(\w+)/gm)) {
    if (m[1]) stages.push(`${m[1]}:${m[2]}`);
  }
  return {
    ts: nowIso,
    issue,
    template,
    result,
    labels,
    model,
    iterations,
    cost,
    complexity,
    stages,
  };
}

/** What the finished runs say, for every issue that has no recorded outcome of its own. */
export function outcomesOfRuns(
  runs: readonly RunSummary[],
  recorded: readonly OutcomeRecord[],
): readonly OutcomeRecord[] {
  const known = new Set(recorded.map((outcome) => outcome.issue));
  return runs.flatMap((run) => {
    if (run.status !== "success" && run.status !== "failure") return [];
    if (run.issue !== undefined && known.has(run.issue)) return [];
    return [
      {
        ts: run.lastTs,
        issue: run.issue ?? run.id,
        template: run.pipeline ?? "standard",
        result: run.status,
        labels: "",
        model: run.model ?? "",
        iterations: run.selfHealCycles + 1,
        cost: run.costUsd,
        stages: run.stages,
      },
    ];
  });
}

export function computeTemplateWeights(
  outcomes: readonly OutcomeRecord[],
  nowIso: string,
): TemplateWeightsPayload {
  const stats = new Map<string, { runs: number; ok: number }>();
  for (const o of outcomes) {
    const cur = stats.get(o.template) ?? { runs: 0, ok: 0 };
    cur.runs += 1;
    if (o.result === "success") cur.ok += 1;
    stats.set(o.template, cur);
  }
  const weights: Record<string, { weight: number; success_rate: number; runs: number }> = {};
  for (const [tpl, s] of stats) {
    const rate = s.runs > 0 ? Math.round((s.ok / s.runs) * 1000) / 1000 : 0.5;
    const weight = Math.round((0.5 + rate) * 100) / 100;
    weights[tpl] = { weight, success_rate: rate, runs: s.runs };
  }
  return { updated_at: nowIso, weights };
}

export function computeIterationModel(
  outcomes: readonly OutcomeRecord[],
  nowIso: string,
): IterationModelPayload {
  const buckets = new Map<string, number[]>();
  for (const o of outcomes) {
    if (o.complexity === undefined) continue;
    const bucket = `complexity_${o.complexity}`;
    const list = buckets.get(bucket) ?? [];
    list.push(o.iterations);
    buckets.set(bucket, list);
  }
  const out: Record<string, number | string> = { updated_at: nowIso };
  for (const [bucket, vals] of buckets) {
    out[bucket] = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10;
  }
  return out as IterationModelPayload;
}

function recommendationFor(status: "high_utilization" | "high_trim" | "healthy") {
  if (status === "high_utilization")
    return "The model's context window gets almost full — split the work into smaller issues, or use a model with a larger window.";
  if (status === "high_trim")
    return "Much of the test output is cut before the agent sees it — make the test command quieter.";
  return "The context window has room, and little of the test output is cut.";
}

function statusFor(avgUtilizationPct: number, avgTrimRatioPct: number) {
  if (avgUtilizationPct >= 85) return "high_utilization";
  if (avgTrimRatioPct >= 30) return "high_trim";
  return "healthy";
}

export function analyzeContextEfficiency(
  events: readonly Readonly<Record<string, unknown>>[],
): ContextEfficiencyReport {
  // How full the model's context window got; the older log called it `utilization_pct`.
  const filled = (e: Readonly<Record<string, unknown>>) =>
    e.budget_utilization ?? e.utilization_pct;
  const ctxEvs = events.filter((e) => filled(e) !== undefined || typeof e.trim_ratio === "number");
  if (ctxEvs.length === 0) {
    return {
      status: "no_data",
      avgUtilizationPct: 0,
      avgTrimRatioPct: 0,
      samples: 0,
      recommendation: "No context-efficiency telemetry events recorded yet.",
    };
  }
  const avgUtilizationPct =
    Math.round(
      (ctxEvs.reduce((s, e) => s + (Number(filled(e) ?? 0) || 0), 0) / ctxEvs.length) * 10,
    ) / 10;
  const avgTrimRatioPct =
    Math.round(
      (ctxEvs.reduce((s, e) => s + (Number(e.trim_ratio ?? 0) || 0), 0) / ctxEvs.length) * 10,
    ) / 10;
  const status = statusFor(avgUtilizationPct, avgTrimRatioPct);
  const recommendation = recommendationFor(status);
  return { status, avgUtilizationPct, avgTrimRatioPct, samples: ctxEvs.length, recommendation };
}

export function renderOptimizeReport(
  outcomes: readonly OutcomeRecord[],
  weights: TemplateWeightsPayload,
  ctxEff: ContextEfficiencyReport,
): string {
  const total = outcomes.length;
  const ok = outcomes.filter((o) => o.result === "success").length;
  const rate = total > 0 ? Math.round((ok / total) * 100) : 0;
  const lines = [
    "Shipwright Self-Optimization Report",
    `  Outcomes analyzed:   ${total} (${ok} succeeded, ${rate}% pass rate)`,
    `  Templates tracked:   ${Object.keys(weights.weights).length}`,
    `  Context efficiency:  ${ctxEff.status} — ${ctxEff.recommendation}`,
  ];
  for (const [tpl, w] of Object.entries(weights.weights)) {
    lines.push(
      `  - template=${tpl}: weight=${w.weight}, success=${Math.round(w.success_rate * 100)}% (n=${w.runs})`,
    );
  }
  return lines.join("\n");
}
