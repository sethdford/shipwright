import { z } from "zod";

export type FleetSubcommand =
  | "start"
  | "stop"
  | "status"
  | "metrics"
  | "discover"
  | "init"
  | "help"
  | "unknown";

export interface FleetCliOptions {
  readonly subcommand: FleetSubcommand;
  readonly rawSubcommand: string;
  readonly configPath: string;
  readonly periodDays: number;
  readonly jsonOutput: boolean;
  readonly restArgs: readonly string[];
}

const FleetRepoConfigSchema = z.object({
  path: z.string().min(1),
  template: z.string().optional(),
  max_parallel: z.number().int().positive().optional(),
  watch_label: z.string().optional(),
  model: z.string().optional(),
});

const FleetDefaultsSchema = z
  .object({
    watch_label: z.string().default("ready-to-build"),
    pipeline_template: z.string().default("autonomous"),
    max_parallel: z.number().int().positive().default(2),
    model: z.string().default("opus"),
  })
  .default({
    watch_label: "ready-to-build",
    pipeline_template: "autonomous",
    max_parallel: 2,
    model: "opus",
  });

const FleetConfigSchema = z.object({
  repos: z.array(FleetRepoConfigSchema),
  defaults: FleetDefaultsSchema.optional(),
  shared_events: z.boolean().optional(),
});

export interface ResolvedFleetRepo {
  readonly path: string;
  readonly template: string;
  readonly maxParallel: number;
  readonly watchLabel: string;
  readonly model: string;
}

export interface FleetConfig {
  readonly repos: readonly ResolvedFleetRepo[];
  readonly sharedEvents: boolean;
}

export interface FleetStateRepo {
  readonly path: string;
  readonly session: string;
  readonly template: string;
  readonly maxParallel: number;
  readonly startedAt: string;
}

export interface FleetState {
  readonly startedAt: string;
  readonly repos: Readonly<Record<string, FleetStateRepo>>;
}

export interface FleetMetricEvent {
  readonly tsEpoch: number;
  readonly type: string;
  readonly result?: string;
  readonly repo?: string;
}

export interface RepoMetricRow {
  readonly repo: string;
  readonly completed: number;
  readonly successes: number;
  readonly failures: number;
  readonly deployFreqPerWeek: number;
  readonly changeFailureRatePct: number;
}

export interface FleetMetricsSummary {
  readonly periodDays: number;
  readonly rows: readonly RepoMetricRow[];
  readonly aggregate: {
    readonly completed: number;
    readonly successes: number;
    readonly failures: number;
    readonly deployFreqPerWeek: number;
    readonly changeFailureRatePct: number;
  };
}

const KNOWN_SUBS = new Set(["start", "stop", "status", "metrics", "discover", "init", "help"]);

interface MutableFleetOpts {
  sub: FleetSubcommand;
  configPath: string;
  periodDays: number;
  jsonOutput: boolean;
}

function consumeFleetFlag(opts: MutableFleetOpts, a: string, next: string | undefined): number {
  if (a === "--config") {
    opts.configPath = next ?? "";
    return 2;
  }
  if (a.startsWith("--config=")) {
    opts.configPath = a.slice("--config=".length);
    return 1;
  }
  if (a === "--help" || a === "-h") {
    opts.sub = "help";
    return 1;
  }
  if (a === "--period" || a.startsWith("--period=")) {
    const val = a === "--period" ? (next ?? "7") : a.slice("--period=".length);
    const n = Number.parseInt(val, 10);
    if (Number.isFinite(n) && n > 0) opts.periodDays = n;
    return a === "--period" ? 2 : 1;
  }
  if (a === "--json") {
    opts.jsonOutput = true;
    return 1;
  }
  return 0;
}

export function parseFleetArgs(args: readonly string[]): FleetCliOptions {
  const raw = args[0] ?? "help";
  const initialSub: FleetSubcommand =
    raw === "--help" || raw === "-h"
      ? "help"
      : KNOWN_SUBS.has(raw)
        ? (raw as FleetSubcommand)
        : "unknown";
  const opts: MutableFleetOpts = {
    sub: initialSub,
    configPath: "",
    periodDays: 7,
    jsonOutput: false,
  };
  const rest = args.slice(1);
  let i = 0;
  while (i < rest.length) {
    const consumed = consumeFleetFlag(opts, rest[i] ?? "", rest[i + 1]);
    if (consumed === 0) break;
    i += consumed;
  }
  return {
    subcommand: opts.sub,
    rawSubcommand: raw,
    configPath: opts.configPath,
    periodDays: opts.periodDays,
    jsonOutput: opts.jsonOutput,
    restArgs: rest.slice(i),
  };
}

export function sessionNameForRepo(repoName: string): string {
  return `shipwright-fleet-${repoName}`;
}

export function parseFleetConfigJson(
  raw: string,
):
  | { readonly ok: true; readonly config: FleetConfig }
  | { readonly ok: false; readonly reason: "invalid_json" | "empty_repos" } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  const res = FleetConfigSchema.safeParse(parsed);
  if (!res.success) return { ok: false, reason: "invalid_json" };
  if (res.data.repos.length === 0) return { ok: false, reason: "empty_repos" };
  const defaults = res.data.defaults ?? {
    watch_label: "ready-to-build",
    pipeline_template: "autonomous",
    max_parallel: 2,
    model: "opus",
  };
  return {
    ok: true,
    config: {
      sharedEvents: res.data.shared_events ?? true,
      repos: res.data.repos.map((r) => ({
        path: r.path,
        template: r.template ?? defaults.pipeline_template,
        maxParallel: r.max_parallel ?? defaults.max_parallel,
        watchLabel: r.watch_label ?? defaults.watch_label,
        model: r.model ?? defaults.model,
      })),
    },
  };
}

export function parseFleetStateJson(raw: string): FleetState | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const reposObj =
      typeof obj.repos === "object" && obj.repos !== null
        ? (obj.repos as Record<string, Record<string, unknown>>)
        : {};
    const repos: Record<string, FleetStateRepo> = {};
    for (const [name, entry] of Object.entries(reposObj)) {
      repos[name] = {
        path: String(entry.path ?? ""),
        session: String(entry.session ?? sessionNameForRepo(name)),
        template: String(entry.template ?? "autonomous"),
        maxParallel: typeof entry.max_parallel === "number" ? entry.max_parallel : 2,
        startedAt: String(entry.started_at ?? ""),
      };
    }
    return { startedAt: String(obj.started_at ?? ""), repos };
  } catch {
    return null;
  }
}
