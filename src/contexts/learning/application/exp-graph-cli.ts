/**
 * Shipwright v9.0 Pillar 3 (`ExpGraph` Anti-Inflation Code-Invalidated Experience Graph):
 * F2 application handler for `shipwright memory graph (--demo | --file <graph.json>) [--json]`.
 */
import { updateCounters } from "../../../shared/kernel/counters";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  detectConflictingLessons,
  type ExperienceNode,
  evaluateAntiInflationWeight,
  invalidateStaleExperienceNodes,
} from "../domain/exp-graph";

export interface ExpGraphIO {
  out(text: string): void;
  err(text: string): void;
}

const DEMO_GRAPH = {
  nodes: [
    {
      id: "exp-1",
      topic: "auth",
      directive: "Check session fence before mutating",
      polarity: "require",
      boundFile: "src/auth.ts",
      boundSymbols: ["verify"],
      boundBlobSha: "sha-old",
      status: "active",
      weight: 0.9,
      pairedTrials: {
        retrievedSurvived: 8,
        retrievedTotal: 10,
        baselineSurvived: 5,
        baselineTotal: 10,
      },
    },
    {
      id: "exp-2",
      topic: "style",
      directive: "Unproven noisy heuristic",
      polarity: "require",
      boundFile: "src/app.ts",
      boundSymbols: ["run"],
      boundBlobSha: "sha-live",
      status: "active",
      weight: 0.8,
      pairedTrials: {
        retrievedSurvived: 5,
        retrievedTotal: 10,
        baselineSurvived: 7,
        baselineTotal: 10,
      },
    },
  ] satisfies ExperienceNode[],
  currentBlobsByFile: { "src/auth.ts": "sha-new", "src/app.ts": "sha-live" },
};

async function loadGraphInput(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ExpGraphIO,
): Promise<{
  readonly nodes: readonly ExperienceNode[];
  readonly currentBlobsByFile: Readonly<Record<string, string | undefined>>;
} | null> {
  if (args.includes("--demo")) return DEMO_GRAPH;
  const idx = args.indexOf("--file");
  const file = idx >= 0 ? args[idx + 1] : undefined;
  if (!file) {
    io.err("Usage: shipwright memory graph (--demo | --file <graph.json>) [--json]\n");
    return null;
  }
  const raw = await ws.readText(file);
  if (raw === null) {
    io.err(`Graph file not found: ${file}\n`);
    return null;
  }
  const parsed = JSON.parse(raw) as {
    nodes?: ExperienceNode[];
    currentBlobsByFile?: Record<string, string | undefined>;
  };
  return {
    nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
    currentBlobsByFile: parsed.currentBlobsByFile ?? {},
  };
}

/** Runs `shipwright memory graph` and updates live v9 telemetry. */
export async function runExpGraphCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ExpGraphIO,
): Promise<number> {
  const loaded = await loadGraphInput(args, ws, io);
  if (!loaded) return 1;
  const inv = invalidateStaleExperienceNodes(loaded.nodes, loaded.currentBlobsByFile);
  const conflicts = detectConflictingLessons(inv.nodes);
  const verdicts = inv.nodes.map((n) => evaluateAntiInflationWeight(n));
  await updateCounters(ws, "v9", (soFar) => ({
    expGraphNodes: Math.max(soFar("expGraphNodes"), inv.nodes.length),
  }));
  const payload = {
    schema: 1,
    totalNodes: inv.nodes.length,
    invalidatedIds: inv.invalidatedIds,
    conflicts,
    verdicts,
  };
  io.out(
    args.includes("--json")
      ? `${JSON.stringify(payload, null, 2)}\n`
      : `ExpGraph: ${inv.nodes.length} nodes (${inv.invalidatedIds.length} invalidated, ${conflicts.length} conflicts)\n`,
  );
  return 0;
}
