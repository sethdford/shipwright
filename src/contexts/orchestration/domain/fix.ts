export interface FixCliOptions {
  readonly action: "run" | "status" | "help";
  readonly goal: string;
  readonly repos: readonly string[];
  readonly reposFrom: string;
  readonly template: string;
  readonly model: string;
  readonly effort: string;
  readonly fallbackModel: string;
  readonly maxParallel: number;
  readonly branchPrefix: string;
  readonly dryRun: boolean;
}

export interface FixRepoEntry {
  readonly name: string;
  readonly path: string;
  readonly status: "pending" | "running" | "pass" | "fail";
  readonly prUrl: string;
  readonly duration: string;
  readonly pid: number;
}

export interface FixSessionState {
  readonly goal: string;
  readonly branch: string;
  readonly template: string;
  readonly started: string;
  readonly sessionId: string;
  readonly status: "running" | "completed" | "partial" | "failed";
  readonly totalDuration?: string;
  readonly repos: readonly FixRepoEntry[];
}

interface MutableFixOpts {
  action: "run" | "status" | "help";
  goal: string;
  repos: string[];
  reposFrom: string;
  template: string;
  model: string;
  effort: string;
  fallbackModel: string;
  maxParallel: number;
  branchPrefix: string;
  dryRun: boolean;
}

function defaultOpts(): MutableFixOpts {
  return {
    action: "run",
    goal: "",
    repos: [],
    reposFrom: "",
    template: "fast",
    model: "",
    effort: "",
    fallbackModel: "",
    maxParallel: 3,
    branchPrefix: "fix/",
    dryRun: false,
  };
}

const STRING_FLAGS: Readonly<
  Record<string, "reposFrom" | "template" | "model" | "effort" | "fallbackModel" | "branchPrefix">
> = {
  "--repos-from": "reposFrom",
  "--pipeline": "template",
  "--model": "model",
  "--effort": "effort",
  "--fallback-model": "fallbackModel",
  "--branch-prefix": "branchPrefix",
};

function applyFlag(opts: MutableFixOpts, arg: string, next: string | undefined): number {
  const val = next ?? "";
  const strKey = STRING_FLAGS[arg];
  if (strKey) {
    opts[strKey] = val;
    return 2;
  }
  if (arg === "--repos") {
    opts.repos = val.split(",").filter((s) => s.length > 0);
    return 2;
  }
  if (arg === "--max-parallel") {
    const parsed = Number.parseInt(val, 10);
    if (Number.isFinite(parsed) && parsed > 0) opts.maxParallel = parsed;
    return 2;
  }
  if (arg === "--dry-run") {
    opts.dryRun = true;
    return 1;
  }
  return 0;
}

export function parseFixArgs(args: readonly string[]): FixCliOptions {
  const opts = defaultOpts();
  let i = 0;
  while (i < args.length) {
    const arg = args[i] ?? "";
    if (arg === "help" || arg === "--help" || arg === "-h") {
      opts.action = "help";
      return opts;
    }
    if (arg === "--status") {
      opts.action = "status";
      return opts;
    }
    const consumed = applyFlag(opts, arg, args[i + 1]);
    if (consumed > 0) {
      i += consumed;
      continue;
    }
    if (!opts.goal && !arg.startsWith("--")) opts.goal = arg;
    i += 1;
  }
  return opts;
}

export function parseReposFromText(content: string): string[] {
  const out: string[] = [];
  for (const raw of content.split(/\r?\n/)) {
    const stripped = (raw.split("#")[0] ?? "").replace(/ /g, "").trim();
    if (stripped.length > 0) out.push(stripped);
  }
  return out;
}

export function sanitizeFixBranch(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50);
}

export function extractPrUrl(logText: string): string {
  const matches = logText.match(/https:\/\/github\.com\/[^ \r\n]+\/pull\/[0-9]+/g);
  return matches && matches.length > 0 ? (matches[matches.length - 1] ?? "-") : "-";
}

export function formatFixDuration(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

export function computeFixFinalStatus(
  successCount: number,
  failCount: number,
): "completed" | "partial" | "failed" {
  if (successCount === 0) return "failed";
  return failCount > 0 ? "partial" : "completed";
}

export function serializeFixSession(state: FixSessionState): string {
  return `${JSON.stringify(
    {
      goal: state.goal,
      branch: state.branch,
      template: state.template,
      started: state.started,
      session_id: state.sessionId,
      status: state.status,
      ...(state.totalDuration ? { total_duration: state.totalDuration } : {}),
      repos: state.repos.map((r) => ({
        name: r.name,
        path: r.path,
        status: r.status,
        pr_url: r.prUrl,
        duration: r.duration,
        pid: r.pid,
      })),
    },
    null,
    2,
  )}\n`;
}

export function parseFixSession(raw: string): FixSessionState | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const reposRaw = Array.isArray(obj.repos) ? (obj.repos as Record<string, unknown>[]) : [];
    const statusRaw = String(obj.status ?? "unknown");
    const status =
      statusRaw === "completed" || statusRaw === "partial" || statusRaw === "failed"
        ? statusRaw
        : "running";
    return {
      goal: String(obj.goal ?? "unknown"),
      branch: String(obj.branch ?? ""),
      template: String(obj.template ?? "fast"),
      started: String(obj.started ?? "unknown"),
      sessionId: String(obj.session_id ?? "unknown"),
      status,
      ...(typeof obj.total_duration === "string" ? { totalDuration: obj.total_duration } : {}),
      repos: reposRaw.map((r) => ({
        name: String(r.name ?? "unknown"),
        path: String(r.path ?? ""),
        status:
          r.status === "pass" || r.status === "fail" || r.status === "running"
            ? r.status
            : "pending",
        prUrl: String(r.pr_url ?? "-"),
        duration: String(r.duration ?? "-"),
        pid: typeof r.pid === "number" ? r.pid : 0,
      })),
    };
  } catch {
    return null;
  }
}

export function formatEventJsonLine(
  type: string,
  fields: Readonly<Record<string, string | number | boolean>>,
  tsIso: string,
  tsEpoch: number,
): string {
  return `${JSON.stringify({ ts: tsIso, ts_epoch: tsEpoch, type, ...fields })}\n`;
}
