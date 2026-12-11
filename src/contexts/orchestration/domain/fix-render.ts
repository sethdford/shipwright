import { type FixCliOptions, type FixSessionState, formatFixDuration } from "./fix";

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
    "  --effort level            Effort level: low, medium, high",
    "  --fallback-model model    Fallback model on rate limits (default: sonnet)",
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
  ].join("\n");
}

export function renderFixHeader(
  opts: FixCliOptions,
  branchName: string,
  repoCount: number,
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

export function renderFixDryRun(
  opts: FixCliOptions,
  expandedRepos: readonly string[],
  branchName: string,
): string {
  const lines = ["▸ Dry run — would execute:"];
  for (const repo of expandedRepos) {
    lines.push(`  cd ${repo} && git checkout -b ${branchName}`);
    lines.push(
      `  sw-pipeline.sh start --goal "${opts.goal}" --pipeline ${opts.template} --skip-gates`,
    );
    lines.push("");
  }
  return lines.join("\n");
}

export function renderFixSummary(
  state: FixSessionState,
  successCount: number,
  failCount: number,
  totalDurSecs: number,
  logDir: string,
): string {
  const lines = [
    "",
    `═══ Fix Complete: "${state.goal}" ═══`,
    "",
    `  ${"Repo".padEnd(16)} ${"Status".padEnd(10)} ${"PR".padEnd(30)} Duration`,
    "  ────────────────────────────────────────────────────────────────",
  ];
  for (const r of state.repos) {
    const icon = r.status === "pass" ? "✓" : r.status === "fail" ? "✗" : "⋯";
    lines.push(
      `  ${r.name.padEnd(16)} ${icon} ${r.status.padEnd(8)} ${r.prUrl.padEnd(30)} ${r.duration}`,
    );
  }
  lines.push("");
  lines.push(
    `  Success: ${successCount}/${state.repos.length}  |  Duration: ${formatFixDuration(totalDurSecs)} (parallel)`,
  );
  if (failCount > 0) {
    lines.push("");
    lines.push(`  Logs: ${logDir}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function renderFixStatus(sessions: readonly FixSessionState[]): string {
  if (sessions.length === 0) return "▸ No fix sessions found.";
  const lines = ["═══ Fix Sessions ═══", ""];
  for (const s of sessions) {
    lines.push(`  ${s.goal}`);
    lines.push(`    Status: ${s.status}  |  Repos: ${s.repos.length}  |  Started: ${s.started}`);
    for (const r of s.repos) {
      const icon = r.status === "pass" ? "✓" : r.status === "fail" ? "✗" : "⋯";
      lines.push(`      ${icon} ${r.name}  ${r.status}  ${r.prUrl}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
