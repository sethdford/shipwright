/** How full the model's context got in the build loop (`shipwright optimize context-efficiency`). Pure (F1). */

export interface ContextEfficiencyReport {
  readonly status: "no_data" | "healthy" | "high_utilization" | "high_trim";
  readonly avgUtilizationPct: number;
  readonly avgTrimRatioPct: number;
  readonly samples: number;
  readonly recommendation: string;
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
