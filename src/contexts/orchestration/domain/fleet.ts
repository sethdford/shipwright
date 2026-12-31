import { readFlags } from "../../../shared/kernel/flags";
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

/** One number of workers for all repositories, shared out anew every so often. */
export interface WorkerPool {
  readonly total_workers: number;
  readonly rebalance_interval_seconds: number;
}

export interface FleetConfig {
  readonly repos: readonly FleetRepoConfig[];
  readonly defaults: FleetDefaults;
  /** Set only when the pool is on. */
  readonly worker_pool?: WorkerPool;
}

export interface FleetRepoState {
  readonly path: string;
  /** Under this name its daemon keeps its queue. */
  readonly repo?: string;
  readonly session: string;
  readonly template: string;
  readonly max_parallel: number;
  readonly started_at: string;
}

export interface FleetState {
  readonly started_at: string;
  readonly repos: Readonly<Record<string, FleetRepoState>>;
  /** The daemons of the fleet read it here, at every look. */
  readonly worker_pool?: WorkerPool;
}

/** In `~/.shipwright`: what runs now, for `fleet stop`, `fleet status` and the daemons themselves. */
export const FLEET_STATE_FILE = "fleet-state.json";

export type FleetCommand =
  | { readonly kind: "start"; readonly configPath: string | null }
  | { readonly kind: "stop" }
  | { readonly kind: "status"; readonly configPath: string | null }
  | { readonly kind: "metrics"; readonly periodDays: number; readonly json: boolean }
  | { readonly kind: "discover"; readonly passThrough: readonly string[] }
  | { readonly kind: "init" }
  | { readonly kind: "help" }
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "unknown"; readonly raw: string };

/** tmux allows no dot or colon in the name of a session. */
export const sessionNameFor = (name: string): string =>
  `shipwright-fleet-${name.replaceAll(/[^\w-]/g, "-")}`;

const lastFolders = (path: string, count: number): string =>
  trimEndChars(path, "/").split("/").filter(Boolean).slice(-count).join("/") || path;

export const repoBasename = (repoPath: string): string => lastFolders(repoPath, 1);

/**
 * What the fleet calls the repository in `path`: its folder, with as many folders above it as it
 * takes to tell it from the others.
 */
export function fleetName(path: string, repos: readonly FleetRepoConfig[]): string {
  const others = repos.map((repo) => repo.path).filter((other) => other !== path);
  const depth = trimEndChars(path, "/").split("/").filter(Boolean).length;
  for (let count = 1; count < depth; count += 1) {
    const name = lastFolders(path, count);
    const session = sessionNameFor(name);
    if (others.every((other) => sessionNameFor(lastFolders(other, count)) !== session)) return name;
  }
  return lastFolders(path, depth);
}

/** `fleet metrics` over `raw` days: a whole number above 0, and 7 when no period is given. */
function metricsCommand(raw: string | undefined, json: boolean): FleetCommand {
  const periodDays = raw === undefined ? 7 : /^\d+$/.test(raw) ? Number(raw) : 0;
  if (Number.isSafeInteger(periodDays) && periodDays > 0) {
    return { kind: "metrics", periodDays, json };
  }
  const message = `Invalid --period: '${raw}' (must be a whole number of days, 1 or more)`;
  return { kind: "invalid", message };
}

export function parseFleetArgs(args: readonly string[]): FleetCommand {
  const [sub = "help", ...rest] = args;
  if (sub === "discover") return { kind: "discover", passThrough: rest };
  // `--period=7` is the same as `--period 7`.
  const words = rest.flatMap((word) => {
    const [, name, value] = /^(--(?:config|period))=(.*)$/.exec(word) ?? [];
    return name === undefined ? [word] : [name, value ?? ""];
  });
  const flags = readFlags(words, ["--config", "--period"]);
  if (flags.has("--help", "-h")) return { kind: "help" };
  const configPath = flags.value("--config") ?? null;
  // `readFlags` drops an option without a value: that one is empty, not left out.
  const period = flags.value("--period") ?? (words.includes("--period") ? "" : undefined);
  switch (sub) {
    case "help":
    case "--help":
    case "-h":
      return { kind: "help" };
    case "start":
      return { kind: "start", configPath };
    case "stop":
      return { kind: "stop" };
    case "status":
      return { kind: "status", configPath };
    case "metrics":
      return metricsCommand(period, flags.has("--json"));
    case "init":
      return { kind: "init" };
    default:
      return { kind: "unknown", raw: sub };
  }
}

const count = (value: unknown, otherwise: number): number =>
  typeof value === "number" && value >= 1 ? Math.floor(value) : otherwise;

function parseWorkerPool(raw: unknown): { readonly worker_pool?: WorkerPool } {
  const pool = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (pool.enabled !== true) return {};
  const everyS = count(pool.rebalance_interval_seconds, 120);
  const total_workers = count(pool.total_workers, 12);
  return { worker_pool: { total_workers, rebalance_interval_seconds: everyS } };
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
      ...parseWorkerPool(obj.worker_pool),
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
      ...(obj.worker_pool ? { worker_pool: obj.worker_pool } : {}),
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
      worker_pool: { enabled: false, total_workers: 12, rebalance_interval_seconds: 120 },
    },
    null,
    2,
  )}\n`;
}
