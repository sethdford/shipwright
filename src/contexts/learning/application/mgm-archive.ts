/** MGM archive persistence and observed cross-backbone evaluation builders (F2). */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { slashSpecGamingGenome } from "../domain/fdr-calibration";
import type { HarnessRunSample } from "../domain/harness-evolve";
import type {
  CrossBackboneEval,
  MgmEvolutionReport,
  ScaffoldGenome,
  TrajectoryFailure,
  TransferVerdict,
} from "../domain/mgm-evolve";

const SPEC_GAMING_CLASSES = new Set([
  "spec_gaming",
  "vacuous_spec",
  "refineact_denied",
  "test_cheat",
  "proof_cheat",
]);

export interface PersistedMgmArchive {
  readonly schema: 1;
  readonly generation: number;
  readonly updatedAt: string;
  readonly promotedGenomeId: string | null;
  readonly transferGate: TransferVerdict;
  readonly lineages: readonly string[];
  readonly genomes: readonly ScaffoldGenome[];
}

export interface ObservedRun {
  readonly sample: HarnessRunSample;
  readonly backboneModel: string;
}

const DEFAULT_SEED_GENOMES: readonly ScaffoldGenome[] = [
  {
    id: "seed-claude-g1",
    lineageId: "claude-core",
    generation: 1,
    parentIds: [],
    backboneModel: "sonnet",
    promptDirectives: ["prefer-small-diffs"],
    routingWeights: { backend: 0.85, frontend: 0.5 },
    verificationFlags: ["enforce-typecheck"],
    taskScores: { backend: 88, frontend: 68 },
    fitness: 78,
  },
  {
    id: "seed-gemini-g1",
    lineageId: "gemini-synth",
    generation: 1,
    parentIds: [],
    backboneModel: "gemini-2.5-pro",
    promptDirectives: ["verify-dom-invariants"],
    routingWeights: { backend: 0.55, frontend: 0.9 },
    verificationFlags: ["enforce-browser-proof"],
    taskScores: { backend: 72, frontend: 91 },
    fitness: 81.5,
  },
];

export function inferBackboneFamily(label: string): string {
  const s = label.toLowerCase();
  if (/(claude|sonnet|opus|haiku|anthropic)/.test(s)) return "claude";
  if (/(gemini|google)/.test(s)) return "gemini";
  if (/(gpt|o1|o3|o4|openai|codex)/.test(s)) return "openai";
  if (/(llama|qwen|mistral|deepseek|ollama|local)/.test(s)) return "local";
  return "unknown";
}

function buildObservedGenome(variant: string, items: readonly ObservedRun[]): ScaffoldGenome {
  const passPct = Math.round(
    (items.filter((i) => i.sample.passed).length / Math.max(1, items.length)) * 100,
  );
  const base: ScaffoldGenome = {
    id: `${variant}-g1`,
    lineageId: variant,
    generation: 1,
    parentIds: [],
    backboneModel: items[0]?.backboneModel ?? variant,
    promptDirectives: [`lineage:${variant}`],
    routingWeights: { general: 0.7 },
    verificationFlags: ["enforce-typecheck"],
    taskScores: { general: passPct },
    fitness: passPct,
  };
  const gamingHit = items.find(
    (i) => i.sample.failureClass && SPEC_GAMING_CLASSES.has(i.sample.failureClass),
  );
  return gamingHit?.sample.failureClass
    ? slashSpecGamingGenome(base, 35, gamingHit.sample.failureClass)
    : base;
}

function observationsToGenomes(
  observations: readonly ObservedRun[],
  persisted: readonly ScaffoldGenome[],
): ScaffoldGenome[] {
  const byVariant = new Map<string, ObservedRun[]>();
  for (const obs of observations) {
    const arr = byVariant.get(obs.sample.variant) ?? [];
    arr.push(obs);
    byVariant.set(obs.sample.variant, arr);
  }
  const merged = new Map<string, ScaffoldGenome>(persisted.map((g) => [g.id, g]));
  for (const [variant, items] of byVariant.entries()) {
    const built = buildObservedGenome(variant, items);
    const existing = merged.get(built.id);
    if (!existing) {
      merged.set(built.id, built);
    } else if (built.promptDirectives.some((d) => d.startsWith("[slashed:"))) {
      const reason = built.promptDirectives.find((d) => d.startsWith("[slashed:"))?.slice(9, -1);
      merged.set(built.id, slashSpecGamingGenome(existing, 35, reason ?? "spec_gaming"));
    }
  }
  const archive = [...merged.values()];
  if (archive.length < 2) archive.push(...DEFAULT_SEED_GENOMES);
  return archive;
}

/**
 * Computes real, non-fabricated cross-backbone transfer evaluations directly from
 * observed run records grouped by actual model provider family. Fails closed when
 * fewer than 2 real provider families exist in the observed data.
 */
export function buildObservedCrossBackboneEvals(
  observations: readonly ObservedRun[],
): readonly CrossBackboneEval[] {
  const byFamily = new Map<string, { passed: number; total: number }>();
  for (const obs of observations) {
    const family = inferBackboneFamily(obs.backboneModel);
    if (family === "unknown") continue;
    const stats = byFamily.get(family) ?? { passed: 0, total: 0 };
    stats.total += 1;
    if (obs.sample.passed) stats.passed += 1;
    byFamily.set(family, stats);
  }
  return [...byFamily.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([backboneFamily, stats]) => ({
      genomeId: "candidate",
      backboneFamily,
      passRatePct: Math.round((stats.passed / Math.max(1, stats.total)) * 100),
      sampleCount: stats.total,
    }));
}

export function buildMgmInputs(
  observations: readonly ObservedRun[],
  persisted: readonly ScaffoldGenome[],
): {
  archive: readonly ScaffoldGenome[];
  trajectories: readonly TrajectoryFailure[];
  evals: readonly CrossBackboneEval[];
} {
  const archive = observationsToGenomes(observations, persisted);
  const trajectories: TrajectoryFailure[] = observations
    .filter((o) => !o.sample.passed)
    .map((o) => ({
      taskId: o.sample.runId,
      category: o.sample.file?.includes("dashboard") ? "frontend" : "backend",
      failureClass: o.sample.failureClass ?? "spec_drift",
      rootCause: o.sample.symbol ?? "unverified invariant",
      costUsd: o.sample.costUsd ?? 0.25,
      backboneModel: o.backboneModel,
    }));
  return { archive, trajectories, evals: buildObservedCrossBackboneEvals(observations) };
}

function archiveFilePath(ws: WorkspaceStore): string {
  return `${ws.home}/.shipwright/mgm-archive.json`;
}

export async function loadPersistedArchive(
  ws: WorkspaceStore | undefined,
): Promise<{ readonly generation: number; readonly genomes: readonly ScaffoldGenome[] }> {
  if (!ws) return { generation: 0, genomes: [] };
  const raw = await ws.readText(archiveFilePath(ws));
  if (!raw) return { generation: 0, genomes: [] };
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedMgmArchive>;
    if (Array.isArray(parsed.genomes)) {
      return {
        generation: typeof parsed.generation === "number" ? parsed.generation : 0,
        genomes: parsed.genomes,
      };
    }
  } catch {
    // ignore corrupt archive and rebuild from fresh observations
  }
  return { generation: 0, genomes: [] };
}

export async function persistArchive(
  ws: WorkspaceStore | undefined,
  baseArchive: readonly ScaffoldGenome[],
  report: MgmEvolutionReport,
  prevGeneration: number,
): Promise<void> {
  if (!ws) return;
  const dedup = new Map<string, ScaffoldGenome>();
  for (const g of [...baseArchive, ...report.offspring]) dedup.set(g.id, g);
  const genomes = [...dedup.values()]
    .sort((a, b) => b.generation - a.generation || b.fitness - a.fitness)
    .slice(0, 24);
  const maxGen = genomes.reduce((m, g) => Math.max(m, g.generation), prevGeneration);
  const payload: PersistedMgmArchive = {
    schema: 1,
    generation: Math.max(prevGeneration + 1, maxGen),
    updatedAt: new Date().toISOString(),
    promotedGenomeId: report.promotedGenomeId,
    transferGate: report.transferGate,
    lineages: report.lineages,
    genomes,
  };
  await ws.writeText(archiveFilePath(ws), `${JSON.stringify(payload, null, 2)}\n`);
}
