import type {
  FleetMetricEvent,
  FleetMetricsSummary,
  FleetState,
  RepoMetricRow,
  ResolvedFleetRepo,
} from "./fleet";

export function serializeFleetState(state: FleetState): string {
  const repos: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(state.repos)) {
    repos[k] = {
      path: v.path,
      session: v.session,
      template: v.template,
      max_parallel: v.maxParallel,
      started_at: v.startedAt,
    };
  }
  return `${JSON.stringify({ started_at: state.startedAt, repos }, null, 2)}\n`;
}

export function serializeFleetConfigTemplate(detectedPaths: readonly string[]): string {
  return `${JSON.stringify(
    {
      repos: detectedPaths.map((path) => ({ path })),
      defaults: {
        watch_label: "ready-to-build",
        pipeline_template: "autonomous",
        max_parallel: 2,
        model: "opus",
      },
      shared_events: true,
      worker_pool: { enabled: false, total_workers: 12, rebalance_interval_seconds: 120 },
    },
    null,
    2,
  )}\n`;
}

export function serializeManagedDaemonConfig(repo: ResolvedFleetRepo): string {
  return `${JSON.stringify(
    {
      watch_label: repo.watchLabel,
      poll_interval: 60,
      max_parallel: repo.maxParallel,
      pipeline_template: repo.template,
      model: repo.model,
      skip_gates: true,
      on_success: { remove_label: repo.watchLabel, add_label: "pipeline/complete" },
      on_failure: { add_label: "pipeline/failed", comment_log_lines: 50 },
    },
    null,
    2,
  )}\n`;
}

export function parseEventsJsonl(raw: string): FleetMetricEvent[] {
  const out: FleetMetricEvent[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof obj.ts_epoch !== "number" || typeof obj.type !== "string") continue;
      out.push({
        tsEpoch: obj.ts_epoch,
        type: obj.type,
        ...(typeof obj.result === "string" ? { result: obj.result } : {}),
        ...(typeof obj.repo === "string" ? { repo: obj.repo } : {}),
      });
    } catch {
      // ignore malformed lines
    }
  }
  return out;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

function buildRepoRow(
  repo: string,
  list: readonly FleetMetricEvent[],
  periodDays: number,
): RepoMetricRow {
  const comp = list.filter((e) => e.type === "pipeline.completed");
  const successes = comp.filter((e) => e.result === "success").length;
  const failures = comp.filter((e) => e.result === "failure").length;
  return {
    repo,
    completed: comp.length,
    successes,
    failures,
    deployFreqPerWeek: periodDays > 0 ? round1(successes / (periodDays / 7)) : 0,
    changeFailureRatePct: comp.length > 0 ? round1((failures / comp.length) * 100) : 0,
  };
}

export function computeFleetMetrics(
  events: readonly FleetMetricEvent[],
  periodDays: number,
  nowEpoch: number,
): FleetMetricsSummary | null {
  const cutoff = nowEpoch - periodDays * 86400;
  const filtered = events.filter((e) => e.tsEpoch >= cutoff);
  if (filtered.length === 0) return null;
  const groups = new Map<string, FleetMetricEvent[]>();
  for (const e of filtered) {
    const key = e.repo && e.repo.length > 0 ? e.repo : "default";
    const list = groups.get(key) ?? [];
    list.push(e);
    groups.set(key, list);
  }
  const rows = [...groups.keys()]
    .sort()
    .map((repo) => buildRepoRow(repo, groups.get(repo) ?? [], periodDays));
  const totalComp = rows.reduce((s, r) => s + r.completed, 0);
  const totalSucc = rows.reduce((s, r) => s + r.successes, 0);
  const totalFail = rows.reduce((s, r) => s + r.failures, 0);
  return {
    periodDays,
    rows,
    aggregate: {
      completed: totalComp,
      successes: totalSucc,
      failures: totalFail,
      deployFreqPerWeek: periodDays > 0 ? round1(totalSucc / (periodDays / 7)) : 0,
      changeFailureRatePct: totalComp > 0 ? round1((totalFail / totalComp) * 100) : 0,
    },
  };
}
