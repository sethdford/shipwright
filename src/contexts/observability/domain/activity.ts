/** Pure domain logic for `shipwright activity` (F1 pure — no I/O). */

export interface ActivityEvent {
  readonly ts: string;
  readonly tsEpoch: number;
  readonly type: string;
  readonly agent: string;
  readonly stage?: string;
  readonly team?: string;
  readonly issue?: string;
  readonly pipeline?: string;
  readonly result?: string;
  readonly durationS?: string;
  readonly file?: string;
  readonly count?: string;
  readonly reason?: string;
  readonly message?: string;
}

export interface ActivityFilter {
  readonly type?: string;
  readonly agent?: string;
  readonly team?: string;
  readonly stage?: string;
}

export type ActivityRequest =
  | { readonly subcommand: "watch"; readonly filter: ActivityFilter }
  | { readonly subcommand: "snapshot"; readonly filter: ActivityFilter }
  | { readonly subcommand: "history"; readonly range: string; readonly filter: ActivityFilter }
  | { readonly subcommand: "stats"; readonly filter: ActivityFilter }
  | { readonly subcommand: "agents"; readonly filter: ActivityFilter };

export type ParseActivityResult =
  | { readonly ok: true; readonly kind: "help" }
  | { readonly ok: true; readonly kind: "run"; readonly request: ActivityRequest }
  | { readonly ok: false; readonly error: string };

export interface ActivityStats {
  readonly totalEvents: number;
  readonly commits: number;
  readonly tests: number;
  readonly stages: number;
  readonly pipelines: number;
  readonly uniqueAgents: number;
  readonly startTime: string;
  readonly endTime: string;
}

const KNOWN_SUBCOMMANDS = new Set(["watch", "snapshot", "history", "stats", "agents"]);

function parseFilterFlags(args: readonly string[]): {
  readonly filter: ActivityFilter;
  readonly positional: readonly string[];
} {
  let type: string | undefined;
  let agent: string | undefined;
  let team: string | undefined;
  let stage: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const cur = args[i];
    if (cur === "--type" && i + 1 < args.length) type = args[++i];
    else if (cur === "--agent" && i + 1 < args.length) agent = args[++i];
    else if (cur === "--team" && i + 1 < args.length) team = args[++i];
    else if (cur === "--stage" && i + 1 < args.length) stage = args[++i];
    else if (cur !== undefined) positional.push(cur);
  }
  return { filter: { type, agent, team, stage }, positional };
}

export function parseActivityArgs(args: readonly string[]): ParseActivityResult {
  const first = args[0] ?? "watch";
  if (first === "help" || first === "-h" || first === "--help") {
    return { ok: true, kind: "help" };
  }
  const hasSubcmd = !first.startsWith("-");
  const subcmd = hasSubcmd ? first : "watch";
  if (!KNOWN_SUBCOMMANDS.has(subcmd)) {
    return { ok: false, error: `Unknown command: ${subcmd}` };
  }
  const rest = hasSubcmd ? args.slice(1) : args;
  const { filter, positional } = parseFilterFlags(rest);
  if (subcmd === "history") {
    return {
      ok: true,
      kind: "run",
      request: { subcommand: "history", range: positional[0] ?? "1h", filter },
    };
  }
  return {
    ok: true,
    kind: "run",
    request: { subcommand: subcmd as "watch" | "snapshot" | "stats" | "agents", filter },
  };
}

export function activityEventIcon(type: string): string {
  switch (type) {
    case "commit":
      return "📦";
    case "test.passed":
      return "✅";
    case "test.failed":
      return "❌";
    case "build":
      return "🔨";
    case "review":
      return "👀";
    case "stage.started":
      return "▶";
    case "stage.completed":
      return "⏹";
    case "pipeline.started":
      return "🚀";
    case "pipeline.completed":
      return "🎯";
    case "file.modified":
      return "✏";
    case "error":
      return "⚠";
    default:
      return "•";
  }
}

export function formatActivityTimestamp(ts: string): string {
  return ts.replace("T", " ").replace(/Z$/, "");
}

export function formatActivityMessage(ev: ActivityEvent): string {
  switch (ev.type) {
    case "stage.started": {
      const base = `Started ${ev.stage ?? ""} stage`;
      return ev.issue ? `${base} (issue #${ev.issue})` : base;
    }
    case "stage.completed":
      return `Completed ${ev.stage ?? ""} in ${ev.durationS ?? "?"}s`;
    case "pipeline.started":
      return `Started ${ev.pipeline ?? "unknown"} pipeline`;
    case "pipeline.completed":
      return `Pipeline finished: ${ev.result ?? "?"}`;
    case "file.modified":
      return `Modified: ${ev.file ?? "?"}`;
    case "test.passed":
      return `Tests passed: ${ev.count ?? "1"}`;
    case "test.failed":
      return `Test failed: ${ev.reason ?? "unknown"}`;
    case "commit":
      return `Committed: ${(ev.message ?? "?").slice(0, 50)}`;
    default:
      return ev.type;
  }
}

function matchPattern(value: string, pattern: string): boolean {
  if (pattern.endsWith("*")) return value.startsWith(pattern.slice(0, -1));
  return value === pattern;
}

export function matchesActivityFilter(ev: ActivityEvent, filter: ActivityFilter): boolean {
  if (filter.type && !matchPattern(ev.type, filter.type)) return false;
  if (filter.agent && ev.agent !== filter.agent) return false;
  if (filter.team && ev.team !== filter.team) return false;
  if (filter.stage && ev.stage !== filter.stage) return false;
  return true;
}

function multFor(rel: RegExpExecArray) {
  if (rel[2] === "s") return 1;
  if (rel[2] === "m") return 60;
  if (rel[2] === "h") return 3600;
  return 86_400;
}

export function parseHistoryCutoffEpoch(range: string, nowEpochSec: number): number {
  if (range === "all") return 0;
  const rel = /^(\d+)([smhd])$/.exec(range);
  if (rel) {
    const num = Number.parseInt(rel[1] ?? "0", 10);
    const mult = multFor(rel);
    return nowEpochSec - num * mult;
  }
  const ms = Date.parse(range);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

export function computeActivityStats(events: readonly ActivityEvent[]): ActivityStats {
  let commits = 0;
  let tests = 0;
  let stages = 0;
  let pipelines = 0;
  const agents = new Set<string>();
  for (const ev of events) {
    if (ev.agent && ev.agent !== "system") agents.add(ev.agent);
    if (ev.type === "commit") commits++;
    else if (ev.type.startsWith("test.")) tests++;
    else if (ev.type.startsWith("stage.")) stages++;
    else if (ev.type.startsWith("pipeline.")) pipelines++;
  }
  return {
    totalEvents: events.length,
    commits,
    tests,
    stages,
    pipelines,
    uniqueAgents: agents.size,
    startTime: events[0]?.ts ?? "",
    endTime: events[events.length - 1]?.ts ?? "",
  };
}

export function latestEventPerAgent(
  events: readonly ActivityEvent[],
  includeSystem: boolean,
): readonly ActivityEvent[] {
  const seen = new Set<string>();
  const out: ActivityEvent[] = [];
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (!ev?.agent) continue;
    if (!includeSystem && ev.agent === "system") continue;
    if (seen.has(ev.agent)) continue;
    seen.add(ev.agent);
    out.push(ev);
  }
  return out;
}
