/**
 * Port of `scripts/sw-intelligence.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { analyzeIssueIntelligence } from "../domain/decision-engine";

export interface IntelligenceIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright intelligence — Issue analysis, pipeline composition, cost & model recommendation",
  "",
  "USAGE",
  "  shipwright intelligence <analyze|compose|recommend-model|predict-cost|search-memory|cache-init|help> [args]",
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

async function handleAnalyze(
  args: readonly string[],
  ws: WorkspaceStore,
  io: IntelligenceIO,
): Promise<number> {
  const text = args.slice(1).join(" ") || "Standard issue";
  const cache = await readCache(ws);
  const existing = cache[text];
  if (existing && Date.now() - existing.savedAt < 3600_000) {
    await emitEvent(ws, "intelligence.cache_hit", { key: text });
    io.out(JSON.stringify(existing.value));
    return 0;
  }
  const result = analyzeIssueIntelligence(text);
  cache[text] = { savedAt: Date.now(), value: result };
  await ws.writeText(cachePath(ws), `${JSON.stringify(cache, null, 2)}\n`);
  await emitEvent(ws, "intelligence.analysis_complete", { complexity: result.complexity });
  io.out(JSON.stringify(result));
  return 0;
}

async function handleModelAndCost(
  sub: string,
  args: readonly string[],
  ws: WorkspaceStore,
  io: IntelligenceIO,
): Promise<number> {
  const text = args.slice(1).join(" ");
  const analysis = analyzeIssueIntelligence(text);
  if (sub === "recommend-model") {
    await emitEvent(ws, "intelligence.model_recommended", { model: analysis.recommended_model });
    io.out(
      JSON.stringify({
        model: analysis.recommended_model,
        reason: `Complexity ${analysis.complexity} (${analysis.risk_level})`,
        source: "heuristic",
      }),
    );
    return 0;
  }
  io.out(
    JSON.stringify({
      estimated_cost_usd: analysis.estimated_cost_usd,
      complexity: analysis.complexity,
      recommended_model: analysis.recommended_model,
    }),
  );
  return 0;
}

export async function runIntelligence(
  args: readonly string[],
  ws: WorkspaceStore,
  io: IntelligenceIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "analyze") return handleAnalyze(args, ws, io);
  if (sub === "recommend-model" || sub === "predict-cost") {
    return handleModelAndCost(sub, args, ws, io);
  }
  if (sub === "compose") {
    io.out(
      JSON.stringify({
        stages: [
          { id: "intake", enabled: true },
          { id: "plan", enabled: true },
          { id: "build", enabled: true },
          { id: "test", enabled: true },
          { id: "pr", enabled: true },
        ],
      }),
    );
    return 0;
  }
  if (sub === "search-memory") {
    io.out(JSON.stringify({ query: args.slice(1).join(" "), results: [] }));
    return 0;
  }
  if (sub === "cache-init") {
    if (!(await ws.exists(cachePath(ws)))) await ws.writeText(cachePath(ws), "{}\n");
    io.out(cachePath(ws));
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}
