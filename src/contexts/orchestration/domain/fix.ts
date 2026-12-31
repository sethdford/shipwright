import { LOOP_EFFORTS, parseLoopEffort } from "../../../shared/kernel/effort";
import { lookUp } from "../../../shared/kernel/flags";
import { formatDuration, trimChars } from "../../../shared/kernel/text";

/** Pure domain logic for `shipwright fix` (bulk fix across multiple repos). */

export interface FixRunOptions {
  readonly goal: string;
  readonly repos: readonly string[];
  readonly reposFrom: string | null;
  readonly template: string;
  readonly model: string;
  readonly effort: string;
  readonly fallbackModel: string;
  readonly maxParallel: number;
  readonly dryRun: boolean;
  readonly branchPrefix: string;
}

export type FixCommand =
  | { readonly kind: "help" }
  | { readonly kind: "status" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "run"; readonly opts: FixRunOptions };

export interface FixRepoState {
  readonly name: string;
  readonly path: string;
  readonly status: "pending" | "running" | "pass" | "fail";
  readonly pr_url: string;
  readonly duration: string;
  readonly pid: number;
}

export interface FixSessionState {
  readonly goal: string;
  readonly branch: string;
  readonly template: string;
  readonly started: string;
  readonly session_id: string;
  readonly status: "running" | "completed" | "partial" | "failed";
  readonly total_duration?: string;
  readonly repos: readonly FixRepoState[];
}

export function sanitizeBranchName(raw: string): string {
  return trimChars(
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "-")
      .replace(/-+/g, "-"),
    "-",
  ).slice(0, 50);
}

export function parseReposFile(content: string): string[] {
  const out: string[] = [];
  for (const rawLine of content.split("\n")) {
    const noComment = rawLine.split("#")[0] ?? "";
    const cleaned = noComment.replace(/ /g, "").trim();
    if (cleaned) out.push(cleaned);
  }
  return out;
}

export function expandTilde(repoPath: string, home: string): string {
  return repoPath.startsWith("~") ? `${home}${repoPath.slice(1)}` : repoPath;
}

export function extractPrUrl(logContent: string): string {
  const matches = logContent.match(/https:\/\/github\.com\/[^\s]+\/pull\/\d+/g);
  return matches && matches.length > 0 ? (matches.at(-1) ?? "-") : "-";
}

type FixFlagKey = "reposFrom" | "template" | "model" | "effort" | "fallbackModel" | "branchPrefix";
const VALUE_FLAGS: Readonly<Record<string, FixFlagKey>> = {
  "--repos-from": "reposFrom",
  "--pipeline": "template",
  "--model": "model",
  "--effort": "effort",
  "--fallback-model": "fallbackModel",
  "--branch-prefix": "branchPrefix",
};

const defaultFixStrings = (): Record<FixFlagKey, string> => ({
  reposFrom: "",
  template: "fast",
  model: "",
  effort: "",
  fallbackModel: "",
  branchPrefix: "fix/",
});

/** Why `fix` refuses this flag's value, in the words `loop` uses; null when it is accepted. */
function valueProblem(key: FixFlagKey, value: string): string | null {
  if (key !== "effort") return null;
  if (!value) return "Missing value for --effort";
  const effort = parseLoopEffort(value);
  return effort.ok ? null : effort.error;
}

/** How many repositories at a time. Anything but a positive number means three. */
function parallelOf(raw: string | undefined): number {
  const n = Math.floor(Number(raw ?? 3));
  return Number.isFinite(n) && n > 0 ? n : 3;
}

export function parseFixArgs(args: readonly string[]): FixCommand {
  const str = defaultFixStrings();
  let goal = "";
  const repos: string[] = [];
  let maxParallel = 3;
  let dryRun = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    const key = lookUp(VALUE_FLAGS, a);
    if (a === "--status") return { kind: "status" };
    if (["help", "--help", "-h"].includes(a)) return { kind: "help" };
    if (a === "--repos") repos.push(...(args[++i] ?? "").split(",").filter(Boolean));
    else if (a === "--max-parallel") maxParallel = parallelOf(args[++i]);
    else if (a === "--dry-run") dryRun = true;
    else if (key) {
      str[key] = args[++i] ?? "";
      const problem = valueProblem(key, str[key]);
      if (problem) return { kind: "error", message: problem };
    } else if (!a.startsWith("--")) goal ||= a;
  }
  return {
    kind: "run",
    opts: { ...str, goal, repos, reposFrom: str.reposFrom || null, maxParallel, dryRun },
  };
}

export function serializeFixState(state: FixSessionState): string {
  return `${JSON.stringify(state, null, 2)}\n`;
}

export function parseFixState(raw: string): FixSessionState | null {
  try {
    const obj = JSON.parse(raw) as Partial<FixSessionState>;
    if (!obj || typeof obj !== "object") return null;
    return {
      goal: typeof obj.goal === "string" ? obj.goal : "unknown",
      branch: typeof obj.branch === "string" ? obj.branch : "",
      template: typeof obj.template === "string" ? obj.template : "fast",
      started: typeof obj.started === "string" ? obj.started : "unknown",
      session_id: typeof obj.session_id === "string" ? obj.session_id : "",
      status:
        obj.status === "completed" ||
        obj.status === "partial" ||
        obj.status === "failed" ||
        obj.status === "running"
          ? obj.status
          : "running",
      total_duration: typeof obj.total_duration === "string" ? obj.total_duration : undefined,
      repos: Array.isArray(obj.repos) ? (obj.repos as FixRepoState[]) : [],
    };
  } catch {
    return null;
  }
}

export function renderFixHeader(
  opts: FixRunOptions,
  repoCount: number,
  branchName: string,
): string {
  const lines = [
    "",
    "╔═══════════════════════════════════════════════════════════════╗",
    "║  Shipwright Fix                                              ║",
    "╚═══════════════════════════════════════════════════════════════╝",
    "",
    `  Goal:       ${opts.goal}`,
    `  Repos:      ${repoCount}`,
    `  Pipeline:   ${opts.template}`,
    `  Branch:     ${branchName}`,
    `  Parallel:   ${opts.maxParallel}`,
  ];
  if (opts.model) lines.push(`  Model:      ${opts.model}`);
  if (opts.effort) lines.push(`  Effort:     ${opts.effort}`);
  if (opts.fallbackModel) lines.push(`  Fallback:   ${opts.fallbackModel}`);
  lines.push("");
  return lines.join("\n");
}

export function fixStatusIcon(r: FixRepoState) {
  if (r.status === "pass") return "✓";
  if (r.status === "fail") return "✗";
  return "⋯";
}

export function renderFixSummary(
  goal: string,
  repos: readonly FixRepoState[],
  successCount: number,
  failCount: number,
  totalDur: number,
  logDir: string,
): string {
  const lines = [
    "",
    `═══ Fix Complete: "${goal}" ═══`,
    "",
    `  ${"Repo".padEnd(16)} ${"Status".padEnd(10)} ${"PR".padEnd(30)} Duration`,
    "  ────────────────────────────────────────────────────────────────",
  ];
  for (const r of repos) {
    const icon = fixStatusIcon(r);
    lines.push(
      `  ${r.name.padEnd(16)} ${icon} ${r.status.padEnd(8)} ${r.pr_url.padEnd(30)} ${r.duration}`,
    );
  }
  lines.push(
    "",
    `  Success: ${successCount}/${repos.length}  |  Duration: ${formatDuration(totalDur)} (parallel)`,
  );
  if (failCount > 0) lines.push("", `  Logs: ${logDir}`);
  lines.push("");
  return lines.join("\n");
}

export function renderFixHelp(): string {
  return [
    "shipwright fix — Bulk fix across multiple repos",
    "",
    "USAGE",
    '  shipwright fix "goal" [options]',
    "",
    "OPTIONS",
    "  --repos dir1,dir2,...     Comma-separated repo paths",
    "  --repos-from file         Read repo paths from file (one per line)",
    "  --pipeline template       Pipeline template (default: fast)",
    "  --model model             Model to use (default: auto)",
    `  --effort level              Effort level: ${LOOP_EFFORTS.join(", ")}`,
    "  --fallback-model model      Fallback model on rate limits (default: sonnet)",
    "  --max-parallel N          Max concurrent pipelines (default: 3)",
    '  --branch-prefix prefix    Branch name prefix (default: "fix/")',
    "  --dry-run                 Show what would happen without executing",
    "  --status                  Show running fix sessions",
    "",
    "EXAMPLES",
    '  shipwright fix "Update lodash to 4.17.21" --repos ~/api,~/web,~/mobile',
    '  shipwright fix "Fix SQL injection in auth" --repos ~/api --pipeline fast',
    '  shipwright fix "Bump Node to 22" --repos-from repos.txt --pipeline hotfix',
    "  shipwright fix --status",
    "",
  ].join("\n");
}
