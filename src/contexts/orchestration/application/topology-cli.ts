/**
 * Pillar 4b (v12.0, ADR-0037): F2 CLI handler for `shipwright route topology`.
 * Red-team hardened: strict `--attempts-file` validation, `--help` support, and null-safe `ws.home` telemetry.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type AttemptArtifact,
  type HomogenizationReport,
  measureAttemptHomogenization,
  selectExecutionTopology,
  type TopologyDecision,
} from "../domain/topology-selector";

export interface TopologyCliIO {
  out(line: string): void;
  err(line: string): void;
}

const TOPOLOGY_USAGE =
  "Usage: shipwright route topology [--files N] [--coupling N] [--ambiguity 0..1] [--pass-rate 0..1] [--budget USD] [--attempts-file <json>] [--threshold 0..1] [--demo] [--json]\n";

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

function flagNum(args: readonly string[], flag: string, fallback: number): number {
  const raw = flagVal(args, flag);
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function renderTopologyHuman(
  decision: TopologyDecision,
  homogenization: HomogenizationReport | null,
): string {
  const lines = [
    `Topology: ${decision.topology} (workers=${decision.workers}, difficulty=${decision.difficultyScore}/100) — ${decision.reason}`,
    `  Orthogonal seeds: ${decision.strategySeeds.join(", ")}`,
  ];
  if (homogenization) {
    lines.push(
      `  Anti-Homogenization: ${homogenization.homogenized ? "CLONES_DETECTED" : "DIVERSE"} (maxJaccard=${homogenization.maxSimilarity})`,
      ...homogenization.reseedDirectives.map((d) => `    -> ${d}`),
    );
  }
  return lines.join("\n");
}

function parseAttemptsFile(raw: string): AttemptArtifact[] | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const out: AttemptArtifact[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      const rec = item as Record<string, unknown>;
      if (typeof rec.attemptId !== "string" || typeof rec.diffText !== "string") return null;
      out.push({
        attemptId: rec.attemptId,
        diffText: rec.diffText,
        strategy: typeof rec.strategy === "string" ? rec.strategy : "default",
      });
    }
    return out;
  } catch {
    return null;
  }
}

async function bumpV12Telemetry(
  ws: WorkspaceStore | undefined,
  reseedCount: number,
): Promise<void> {
  if (!ws?.home) return;
  const path = `${ws.home}/.shipwright/v12-telemetry.json`;
  const existing = await ws.readText(path).catch(() => null);
  let data: Record<string, unknown> = {};
  if (existing) {
    try {
      const parsed = JSON.parse(existing) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      data = {};
    }
  }
  const prevTop =
    typeof data.topologiesSelected === "number" && Number.isFinite(data.topologiesSelected)
      ? data.topologiesSelected
      : 0;
  const prevRes =
    typeof data.homogenizationReseeds === "number" && Number.isFinite(data.homogenizationReseeds)
      ? data.homogenizationReseeds
      : 0;
  data.topologiesSelected = prevTop + 1;
  if (reseedCount > 0) data.homogenizationReseeds = prevRes + reseedCount;
  data.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(data, null, 2)}\n`).catch(() => {});
}

const DEMO_ATTEMPTS: readonly AttemptArtifact[] = [
  {
    attemptId: "a1",
    strategy: "minimal-local-fix",
    diffText: "const x = Math.max(0, v); return x;",
  },
  {
    attemptId: "a2",
    strategy: "minimal-local-fix",
    diffText: "// disguised clone\nconst x = Math.max(0, v); return x;",
  },
  {
    attemptId: "a3",
    strategy: "state-machine-guard",
    diffText: "if (v < 0) throw new RangeError('neg');",
  },
];

async function loadAttemptsArg(
  args: readonly string[],
  io: TopologyCliIO,
  ws?: WorkspaceStore,
): Promise<
  | { readonly ok: true; readonly attempts: readonly AttemptArtifact[] | null }
  | { readonly ok: false }
> {
  const attemptsPath = flagVal(args, "--attempts-file");
  if (!attemptsPath) {
    return { ok: true, attempts: args.includes("--demo") ? DEMO_ATTEMPTS : null };
  }
  if (!ws) {
    io.err("WorkspaceStore required to read --attempts-file");
    return { ok: false };
  }
  const full = attemptsPath.startsWith("/") ? attemptsPath : `${ws.cwd}/${attemptsPath}`;
  const raw = await ws.readText(full);
  if (raw === null) {
    io.err(`Failed to read --attempts-file ${attemptsPath}: file not found`);
    return { ok: false };
  }
  const parsed = parseAttemptsFile(raw);
  if (!parsed) {
    io.err(`Invalid attempts JSON array in ${attemptsPath}`);
    return { ok: false };
  }
  return { ok: true, attempts: parsed };
}

export async function runTopologyCli(
  args: readonly string[],
  io: TopologyCliIO,
  ws?: WorkspaceStore,
): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    io.out(TOPOLOGY_USAGE);
    return 0;
  }
  const json = args.includes("--json");
  const decision = selectExecutionTopology({
    estimatedFiles: flagNum(args, "--files", 4),
    astCouplingDegree: flagNum(args, "--coupling", 5),
    ambiguityScore: flagNum(args, "--ambiguity", 0.35),
    ledgerPriorPassRate: flagNum(args, "--pass-rate", 0.65),
    budgetUsd: flagNum(args, "--budget", 10),
  });
  const loaded = await loadAttemptsArg(args, io, ws);
  if (!loaded.ok) return 2;
  const threshold = flagNum(args, "--threshold", 0.85);
  const homogenization = loaded.attempts
    ? measureAttemptHomogenization(loaded.attempts, threshold)
    : null;
  await bumpV12Telemetry(ws, homogenization?.reseedDirectives.length ?? 0);
  io.out(
    json
      ? JSON.stringify({ decision, ...(homogenization ? { homogenization } : {}) }, null, 2)
      : renderTopologyHuman(decision, homogenization),
  );
  return 0;
}
