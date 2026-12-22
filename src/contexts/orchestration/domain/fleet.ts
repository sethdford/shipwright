import { trimEndChars } from "../../../shared/kernel/text";

/** Pure domain logic for `shipwright fleet` (multi-repo daemon orchestration & metrics). */

export interface FleetRepoConfig {
  readonly path: string;
  readonly template?: string;
  readonly max_parallel?: number;
  readonly watch_label?: string;
  readonly model?: string;
}

export interface FleetDefaults {
  readonly watch_label: string;
  readonly pipeline_template: string;
  readonly max_parallel: number;
  readonly model: string;
}

export interface FleetConfig {
  readonly repos: readonly FleetRepoConfig[];
  readonly defaults: FleetDefaults;
  readonly shared_events: boolean;
  readonly worker_pool?: {
    readonly enabled?: boolean;
    readonly total_workers?: number;
    readonly rebalance_interval_seconds?: number;
  };
}

export interface FleetRepoState {
  readonly path: string;
  readonly session: string;
  readonly template: string;
  readonly max_parallel: number;
  readonly started_at: string;
}

export interface FleetState {
  readonly started_at: string;
  readonly repos: Readonly<Record<string, FleetRepoState>>;
  readonly rebalancer_pid?: number;
  readonly distributed_loop_pid?: number;
}

export type FleetCommand =
  | { readonly kind: "start"; readonly configPath: string | null }
  | { readonly kind: "stop" }
  | { readonly kind: "status"; readonly configPath: string | null }
  | { readonly kind: "metrics"; readonly periodDays: number; readonly json: boolean }
  | { readonly kind: "discover"; readonly passThrough: readonly string[] }
  | { readonly kind: "init" }
  | { readonly kind: "help" }
  | { readonly kind: "unknown"; readonly raw: string };

export function sessionNameForRepo(repoPath: string): string {
  const base = trimEndChars(repoPath, "/").split("/").at(-1) || repoPath;
  return `shipwright-fleet-${base}`;
}

export function repoBasename(repoPath: string): string {
  return trimEndChars(repoPath, "/").split("/").at(-1) || repoPath;
}

export function parseFleetArgs(args: readonly string[]): FleetCommand {
  const sub = args[0] ?? "help";
  const rest = args.slice(1);
  if (sub === "discover") return { kind: "discover", passThrough: rest };

  let configPath: string | null = null;
  let periodDays = 7;
  let json = false;
  let helpRequested = false;

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    if (a === "--config") configPath = rest[++i] ?? "";
    else if (a.startsWith("--config=")) configPath = a.slice("--config=".length);
    else if (a === "--period") {
      const n = Number(rest[++i] ?? "7");
      periodDays = Number.isFinite(n) && n > 0 ? Math.floor(n) : 7;
    } else if (a.startsWith("--period=")) {
      const n = Number(a.slice("--period=".length));
      periodDays = Number.isFinite(n) && n > 0 ? Math.floor(n) : 7;
    } else if (a === "--json") json = true;
    else if (a === "--help" || a === "-h") helpRequested = true;
  }

  if (helpRequested || sub === "help" || sub === "--help" || sub === "-h") return { kind: "help" };
  switch (sub) {
    case "start":
      return { kind: "start", configPath };
    case "stop":
      return { kind: "stop" };
    case "status":
      return { kind: "status", configPath };
    case "metrics":
      return { kind: "metrics", periodDays, json };
    case "init":
      return { kind: "init" };
    default:
      return { kind: "unknown", raw: sub };
  }
}

export function parseFleetConfig(
  raw: string,
): { ok: true; config: FleetConfig } | { ok: false; error: "invalid_json" | "empty_repos" } {
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ok: false, error: "invalid_json" };
    obj = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, error: "invalid_json" };
  }
  const repos = Array.isArray(obj.repos) ? (obj.repos as FleetRepoConfig[]) : [];
  if (repos.length === 0) return { ok: false, error: "empty_repos" };
  const d = (obj.defaults && typeof obj.defaults === "object" ? obj.defaults : {}) as Record<
    string,
    unknown
  >;
  return {
    ok: true,
    config: {
      repos,
      defaults: {
        watch_label: typeof d.watch_label === "string" ? d.watch_label : "ready-to-build",
        pipeline_template:
          typeof d.pipeline_template === "string" ? d.pipeline_template : "autonomous",
        max_parallel: typeof d.max_parallel === "number" ? d.max_parallel : 2,
        model: typeof d.model === "string" ? d.model : "opus",
      },
      shared_events: obj.shared_events !== false,
      worker_pool:
        obj.worker_pool && typeof obj.worker_pool === "object"
          ? (obj.worker_pool as FleetConfig["worker_pool"])
          : undefined,
    },
  };
}

export function parseFleetState(raw: string): FleetState | null {
  try {
    const obj = JSON.parse(raw) as Partial<FleetState>;
    if (!obj || typeof obj !== "object") return null;
    return {
      started_at: typeof obj.started_at === "string" ? obj.started_at : "",
      repos: obj.repos && typeof obj.repos === "object" ? obj.repos : {},
      rebalancer_pid: typeof obj.rebalancer_pid === "number" ? obj.rebalancer_pid : undefined,
      distributed_loop_pid:
        typeof obj.distributed_loop_pid === "number" ? obj.distributed_loop_pid : undefined,
    };
  } catch {
    return null;
  }
}

export function serializeFleetState(state: FleetState): string {
  return `${JSON.stringify(state, null, 2)}\n`;
}

export function buildManagedDaemonConfigJson(
  repo: FleetRepoConfig,
  defaults: FleetDefaults,
): string {
  const label = repo.watch_label ?? defaults.watch_label;
  return `${JSON.stringify(
    {
      watch_label: label,
      poll_interval: 60,
      max_parallel: repo.max_parallel ?? defaults.max_parallel,
      pipeline_template: repo.template ?? defaults.pipeline_template,
      model: repo.model ?? defaults.model,
      skip_gates: true,
      on_success: { remove_label: label, add_label: "pipeline/complete" },
      on_failure: { add_label: "pipeline/failed", comment_log_lines: 50 },
    },
    null,
    2,
  )}\n`;
}

export function buildInitFleetConfigJson(detectedRepos: readonly string[]): string {
  return `${JSON.stringify(
    {
      repos: detectedRepos.map((path) => ({ path })),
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

export function formatFleetEventJsonl(
  ts: string,
  type: string,
  fields: Readonly<Record<string, string | number>>,
): string {
  return `${JSON.stringify({ ts, type, ...fields })}\n`;
}

export function allocateWorkersProportional(
  demands: readonly number[],
  totalWorkers: number,
): number[] {
  const n = demands.length;
  if (n === 0) return [];
  const totalDemand = demands.reduce((a, b) => a + Math.max(0, b), 0);
  const alloc = demands.map((d) => {
    const raw =
      totalDemand === 0
        ? Math.floor(totalWorkers / n)
        : Math.round((Math.max(0, d) / totalDemand) * totalWorkers);
    return Math.max(1, raw);
  });
  let sum = alloc.reduce((a, b) => a + b, 0);
  while (sum > totalWorkers) {
    let maxIdx = 0;
    for (let i = 1; i < n; i++) {
      if ((alloc[i] ?? 0) > (alloc[maxIdx] ?? 0)) maxIdx = i;
    }
    if ((alloc[maxIdx] ?? 0) <= 1) break;
    alloc[maxIdx] = (alloc[maxIdx] ?? 1) - 1;
    sum--;
  }
  return alloc;
}
