/**
 * Shipwright v9.0 Pillar 2 (`HarnessTax`):
 * F2 application use case for `shipwright harness <audit|prune>`.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  auditHarnessTax,
  type HarnessTurnSample,
  recommendHarnessPrunes,
} from "../domain/harness-tax";

export interface HarnessIO {
  out(text: string): void;
  err(text: string): void;
}

const HELP_TEXT = [
  "shipwright harness — HarnessTax Overhead Profiler & Auto-Pruner (UC Berkeley, v9.0)",
  "",
  "USAGE",
  "  shipwright harness audit --file <trace.json> [--json]",
  "  shipwright harness prune --file <trace.json> [--json]",
  "  shipwright harness audit --demo [--json]",
  "",
  "EXIT CODES",
  "  0  Harness is LEAN or MODERATE_TAX (<= 2.0x)",
  "  2  HIGH_TAX (> 2.0x overhead) detected — pruning recommended",
].join("\n");

const DEMO_TURNS: readonly HarnessTurnSample[] = [
  {
    turn: 1,
    stage: "build",
    tool: "read",
    targetPath: "src/main.ts",
    promptTokens: 20_000,
    cachedPromptTokens: 4_000,
    completionTokens: 400,
    toolOutputTokens: 1_200,
    costUsd: 0.4,
  },
  {
    turn: 2,
    stage: "build",
    tool: "read",
    targetPath: "src/main.ts",
    promptTokens: 26_000,
    cachedPromptTokens: 4_000,
    completionTokens: 500,
    toolOutputTokens: 11_000,
    costUsd: 0.55,
  },
  {
    turn: 3,
    stage: "build",
    tool: "bash",
    promptTokens: 32_000,
    cachedPromptTokens: 5_000,
    completionTokens: 600,
    toolOutputTokens: 14_000,
    costUsd: 0.65,
    deadRetry: true,
  },
];

function parseHarnessArgs(args: readonly string[]) {
  const sub = args[0] ?? "help";
  let file = "";
  let demo = false;
  let json = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if ((a === "--file" || a === "-f") && args[i + 1]) file = args[++i] ?? "";
    else if (a === "--demo") demo = true;
    else if (a === "--json") json = true;
  }
  return { sub, file, demo, json };
}

async function loadTurns(
  file: string,
  demo: boolean,
  ws: WorkspaceStore,
  io: HarnessIO,
): Promise<{ readonly runId: string; readonly turns: readonly HarnessTurnSample[] } | null> {
  if (demo) return { runId: "demo-harness-run", turns: DEMO_TURNS };
  if (!file) {
    io.err("Usage: shipwright harness <audit|prune> --file <trace.json> [--json]\n");
    return null;
  }
  const raw = await ws.readText(file);
  if (raw === null) {
    io.err(`Trace file not found: ${file}\n`);
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as { runId?: string; turns?: HarnessTurnSample[] };
    return { runId: parsed.runId ?? file, turns: Array.isArray(parsed.turns) ? parsed.turns : [] };
  } catch {
    io.err(`Invalid JSON trace: ${file}\n`);
    return null;
  }
}

async function recordHarnessTelemetry(ws: WorkspaceStore): Promise<void> {
  const path = `${ws.home}/.shipwright/v9-telemetry.json`;
  let prev: Record<string, unknown> = {};
  try {
    const raw = await ws.readText(path);
    if (raw) prev = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    prev = {};
  }
  const next = {
    ...prev,
    harnessAudits: (Number(prev.harnessAudits ?? 0) || 0) + 1,
    lastUpdatedAt: new Date().toISOString(),
  };
  await ws.writeText(path, `${JSON.stringify(next, null, 2)}\n`).catch(() => {});
}

/** Runs `shipwright harness <audit|prune>`. */
export async function runHarnessCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: HarnessIO,
): Promise<number> {
  const opts = parseHarnessArgs(args);
  if (opts.sub === "help" || opts.sub === "--help" || opts.sub === "-h") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (opts.sub !== "audit" && opts.sub !== "prune") {
    io.err(`Unknown harness subcommand: ${opts.sub}\n\n${HELP_TEXT}\n`);
    return 1;
  }
  const loaded = await loadTurns(opts.file, opts.demo, ws, io);
  if (!loaded) return 1;
  const report = auditHarnessTax(loaded.runId, loaded.turns);
  await recordHarnessTelemetry(ws);
  if (opts.sub === "prune") {
    const plan = recommendHarnessPrunes(report);
    io.out(
      opts.json
        ? `${JSON.stringify(plan, null, 2)}\n`
        : `HarnessTax ${report.grade} (${report.effectiveCostMultiplier}x -> projected ${plan.projectedMultiplierAfterPrune}x, ${plan.actions.length} prunes)\n`,
    );
    return report.grade === "HIGH_TAX" ? 2 : 0;
  }
  io.out(
    opts.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : `HarnessTax ${report.grade}: ${report.effectiveCostMultiplier}x ($${report.totalTaxUsd} tax / $${report.totalCostUsd} total, cache ${(report.promptCacheHitRate * 100).toFixed(1)}%)\n`,
  );
  return report.grade === "HIGH_TAX" ? 2 : 0;
}
