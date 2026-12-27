/** How far a stage's time is from its usual time, for `shipwright predict` (F1: no I/O). */

export interface AnomalyCheckResult {
  readonly status: "normal" | "warning" | "critical";
  readonly ratio: number;
  readonly value: number;
  readonly baseline: number;
}

function statusFor(value: number, baseline: number) {
  if (value > baseline * 3) return "critical";
  if (value > baseline * 2) return "warning";
  return "normal";
}

export function detectDurationAnomaly(value: number, baseline: number | null): AnomalyCheckResult {
  if (!baseline || baseline <= 0) {
    return { status: "normal", ratio: 1, value, baseline: baseline ?? 0 };
  }
  const ratio = Number((value / baseline).toFixed(2));
  const status = statusFor(value, baseline);
  return { status, ratio, value, baseline };
}

export function updateEmaBaseline(previous: number | null, current: number, alpha = 0.1): number {
  if (previous === null || !Number.isFinite(previous)) return current;
  return Math.round((previous * (1 - alpha) + current * alpha) * 100) / 100;
}
