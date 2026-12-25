/**
 * Port of `scripts/sw-intelligence.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { assessIssue, type IssueAssessment } from "../domain/issue-size";
import type { RoutingPorts } from "../ports";
import { parseIssueText } from "./issue-text";
import { loadRoutingStats } from "./route";

export interface IntelligenceIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright intelligence — Issue analysis, cost & model recommendation",
  "",
  "USAGE",
  "  shipwright intelligence <analyze|recommend-model|predict-cost|cache-init|help> [args]",
].join("\n");

function cachePath(ws: WorkspaceStore): string {
  return ws.env.SHIPWRIGHT_INTELLIGENCE_CACHE ?? `${ws.cwd}/.claude/intelligence-cache.json`;
}

async function emitEvent(
  ws: WorkspaceStore,
  type: string,
  data: Record<string, unknown>,
): Promise<void> {
  const file = ws.env.EVENTS_FILE ?? `${ws.home}/.shipwright/events.jsonl`;
  const prev = (await ws.readText(file)) ?? "";
  await ws.writeText(
    file,
    `${prev}${JSON.stringify({ type, ...data, ts: new Date().toISOString() })}\n`,
  );
}

async function readCache(
  ws: WorkspaceStore,
): Promise<Record<string, { savedAt: number; value: unknown }>> {
  const raw = await ws.readText(cachePath(ws));
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, { savedAt: number; value: unknown }>;
  } catch {
    return {};
  }
}

function refuseText(sub: string, io: IntelligenceIO): number {
  io.err(`Usage: shipwright intelligence ${sub} <issue text>`);
  return 1;
}

function analysisOf({ points, effort, risk, route, reasons }: IssueAssessment) {
  return {
    complexity: points,
    effort,
    risk_level: risk.level,
    recommended_template: route.template,
    recommended_model: route.model,
    key_risks: risk.factors,
    size_reasons: reasons,
  };
}

async function handleAnalyze(
  args: readonly string[],
  ws: WorkspaceStore,
  io: IntelligenceIO,
): Promise<number> {
  const text = args.slice(1).join(" ");
  if (!text.trim()) return refuseText("analyze", io);
  const cache = await readCache(ws);
  const existing = cache[text];
  if (existing && Date.now() - existing.savedAt < 3600_000) {
    await emitEvent(ws, "intelligence.cache_hit", { key: text });
    io.out(JSON.stringify(existing.value));
    return 0;
  }
  const result = analysisOf(assessIssue(parseIssueText(text)));
  cache[text] = { savedAt: Date.now(), value: result };
  await ws.writeText(cachePath(ws), `${JSON.stringify(cache, null, 2)}\n`);
  await emitEvent(ws, "intelligence.analysis_complete", { complexity: result.complexity });
  io.out(JSON.stringify(result));
  return 0;
}

async function handleModel(
  { points, risk, route }: IssueAssessment,
  ws: WorkspaceStore,
  io: IntelligenceIO,
): Promise<number> {
  await emitEvent(ws, "intelligence.model_recommended", { model: route.model });
  io.out(
    JSON.stringify({
      model: route.model,
      reason: `Complexity ${points} (${risk.level})`,
      source: "heuristic",
    }),
  );
  return 0;
}

/** What finished runs of this size cost on average. Without such runs there is no estimate. */
async function handleCost(
  { points, tier, route }: IssueAssessment,
  routing: RoutingPorts,
  io: IntelligenceIO,
): Promise<number> {
  const stats = await loadRoutingStats(routing);
  if (!stats.ok) {
    io.err(`Cannot read the routing log: ${stats.error.message}`);
    return 1;
  }
  const past = stats.value.tiers.find((t) => t.tier === tier);
  const runs = past?.costed ?? 0;
  io.out(
    JSON.stringify({
      estimated_cost_usd: past && runs > 0 ? Number((past.costUsd / runs).toFixed(2)) : null,
      based_on_runs: runs,
      complexity: points,
      recommended_model: route.model,
    }),
  );
  return 0;
}

export async function runIntelligence(
  args: readonly string[],
  ws: WorkspaceStore,
  io: IntelligenceIO,
  routing: () => RoutingPorts,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "analyze") return handleAnalyze(args, ws, io);
  if (sub === "recommend-model" || sub === "predict-cost") {
    const text = args.slice(1).join(" ");
    if (!text.trim()) return refuseText(sub, io);
    const assessed = assessIssue(parseIssueText(text));
    return sub === "recommend-model"
      ? handleModel(assessed, ws, io)
      : handleCost(assessed, routing(), io);
  }
  if (sub === "cache-init") {
    if (!(await ws.exists(cachePath(ws)))) await ws.writeText(cachePath(ws), "{}\n");
    io.out(cachePath(ws));
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}
