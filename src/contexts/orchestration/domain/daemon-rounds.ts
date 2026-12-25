export interface DaemonEvent {
  readonly type: string;
  readonly ts?: string;
  readonly tsEpoch?: number;
  readonly result?: string;
  /** Whether the daemon tries a failed run again (`retry`) or gave up on it (`escalate`). */
  readonly decision?: string;
  readonly durationS?: number;
  readonly stage?: string;
  readonly issue?: string | number;
  readonly cycle?: number;
  readonly passed?: boolean | string;
  /** How often the run had to repair its own work after a failed stage. */
  readonly selfHealCycles?: number;
}

/**
 * The rounds that each issue took. Bash runs wrote one event for each round; a run of today says at
 * its end how often it had to repair itself, and a later run of the same issue is one more round.
 */
function roundsOf(events: readonly DaemonEvent[]): readonly DaemonEvent[] {
  const written = events.filter((e) => e.type === "compound.cycle");
  const soFar = new Map<string, number>();
  const counted = events.flatMap((e) => {
    if (e.type !== "pipeline.completed" || e.selfHealCycles === undefined) return [];
    const issue = String(e.issue ?? "");
    const first = (soFar.get(issue) ?? 0) + 1;
    const last = first + e.selfHealCycles;
    soFar.set(issue, last);
    const passed = e.result === "success";
    if (last === first) return [{ ...e, cycle: first, passed }];
    return [
      { ...e, cycle: first, passed: false },
      { ...e, cycle: last, passed },
    ];
  });
  return [...written, ...counted];
}

/** How many issues passed on their first round, and how many rounds an issue takes. */
export function computeCompoundStats(events: readonly DaemonEvent[]) {
  const cycles = roundsOf(events);
  const firstPass = cycles.filter((e) => e.cycle === 1);
  const firstPassSuccess = firstPass.filter((e) => e.passed === true || e.passed === "true").length;
  const firstPassPct =
    firstPass.length > 0 ? Math.round((firstPassSuccess / firstPass.length) * 100) : 0;
  const maxByIssue = new Map<string, number>();
  for (const c of cycles) {
    const key = String(c.issue ?? "");
    const cur = c.cycle ?? 0;
    if (cur > (maxByIssue.get(key) ?? 0)) maxByIssue.set(key, cur);
  }
  const avg =
    maxByIssue.size > 0
      ? Math.floor(([...maxByIssue.values()].reduce((a, b) => a + b, 0) / maxByIssue.size) * 10) /
        10
      : 0;
  return { firstPassPct, avgCycles: avg, firstPassSuccess, firstPassTotal: firstPass.length };
}
