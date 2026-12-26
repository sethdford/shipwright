import { byCodeUnit } from "../../../shared/kernel/order";

/**
 * MGM Cross-Lineage Scaffold Evolution & Reaction-Norm Multi-Trajectory Mutation.
 * Pure domain (F1 — zero I/O). Implements Meta-Genetic-Mutation (MGM) archive
 * evolution with niche diversity, cross-lineage hybridization, and cross-backbone
 * transfer verification.
 */

export interface ScaffoldGenome {
  readonly id: string;
  readonly lineageId: string;
  readonly generation: number;
  readonly parentIds: readonly string[];
  readonly backboneModel: string;
  readonly promptDirectives: readonly string[];
  readonly routingWeights: Readonly<Record<string, number>>;
  readonly verificationFlags: readonly string[];
  readonly taskScores: Readonly<Record<string, number>>;
  readonly fitness: number;
}

export interface TrajectoryFailure {
  readonly taskId: string;
  readonly category: string;
  readonly failureClass: string;
  readonly rootCause: string;
  readonly costUsd: number;
  readonly backboneModel: string;
}

export interface CrossBackboneEval {
  readonly genomeId: string;
  readonly backboneFamily: string;
  readonly passRatePct: number;
  readonly sampleCount: number;
}

export interface TransferVerdict {
  readonly transferred: boolean;
  readonly familiesTested: readonly string[];
  readonly minFamilyPassPct: number;
  readonly avgPassPct: number;
  readonly reason: string;
}

export interface MgmEvolutionReport {
  readonly mode: "mgm" | "hybrid";
  readonly archiveSize: number;
  readonly lineages: readonly string[];
  readonly selectedParents: readonly string[];
  readonly offspring: readonly ScaffoldGenome[];
  readonly transferGate: TransferVerdict;
  readonly promotedGenomeId: string | null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function meanScore(scores: Readonly<Record<string, number>>): number {
  const vals = Object.values(scores);
  if (vals.length === 0) return 0;
  return round2(vals.reduce((s, v) => s + v, 0) / vals.length);
}

/**
 * Selects diverse parents from the archive using MAP-Elites niche coverage:
 * picks the best genome per task category and ensures at least two distinct
 * lineages are represented when available.
 */
export function selectArchiveParents(
  archive: readonly ScaffoldGenome[],
  maxParents = 4,
): readonly ScaffoldGenome[] {
  if (archive.length <= 1) return archive;
  const byCategory = new Map<string, ScaffoldGenome>();
  for (const g of archive) {
    for (const [cat, score] of Object.entries(g.taskScores)) {
      const cur = byCategory.get(cat);
      if (!cur || score > (cur.taskScores[cat] ?? -1)) byCategory.set(cat, g);
    }
  }
  const picked: ScaffoldGenome[] = [];
  const seen = new Set<string>();
  const add = (g: ScaffoldGenome) => {
    if (!seen.has(g.id) && picked.length < maxParents) {
      seen.add(g.id);
      picked.push(g);
    }
  };
  for (const g of byCategory.values()) add(g);
  const sorted = [...archive].sort((a, b) => b.fitness - a.fitness);
  for (const g of sorted) {
    if (picked.every((p) => p.lineageId !== g.lineageId)) add(g);
  }
  for (const g of sorted) add(g);
  return picked;
}

function synthesizeInvariantDirectives(trajectories: readonly TrajectoryFailure[]): {
  readonly directives: readonly string[];
  readonly flags: readonly string[];
} {
  const byClass = new Map<string, TrajectoryFailure[]>();
  for (const t of trajectories) {
    const arr = byClass.get(t.failureClass) ?? [];
    arr.push(t);
    byClass.set(t.failureClass, arr);
  }
  const directives: string[] = [];
  const flags: string[] = [];
  for (const [cls, items] of byClass) {
    const categories = [...new Set(items.map((i) => i.category))].sort(byCodeUnit).join("+");
    directives.push(
      `[invariant:${cls}] guard across ${categories} (${items.length} trajectories): verify ${items[0]?.rootCause ?? cls}`,
    );
    if (cls.includes("test") || cls.includes("spec")) flags.push("enforce-spec-synth");
    if (cls.includes("security") || cls.includes("policy")) flags.push("enforce-refineact");
    if (cls.includes("timeout") || cls.includes("flaky")) flags.push("enforce-twin-replay");
  }
  return { directives, flags: [...new Set(flags)] };
}

/**
 * Reaction-norm mutation: updates a scaffold from *multiple* failure trajectories
 * simultaneously so generated prompt directives capture cross-task invariants
 * instead of overfitting to a single failing issue.
 */
export function reactionNormMutate(
  parent: ScaffoldGenome,
  trajectories: readonly TrajectoryFailure[],
): ScaffoldGenome {
  const { directives, flags } = synthesizeInvariantDirectives(trajectories);
  const mergedDirectives = [...new Set([...parent.promptDirectives, ...directives])].slice(-12);
  const mergedFlags = [...new Set([...parent.verificationFlags, ...flags])];
  const nextWeights: Record<string, number> = { ...parent.routingWeights };
  for (const t of trajectories) {
    const prev = nextWeights[t.category] ?? 0.5;
    nextWeights[t.category] = round2(Math.min(1, prev + 0.08));
  }
  return {
    id: `${parent.lineageId}-g${parent.generation + 1}-rn`,
    lineageId: parent.lineageId,
    generation: parent.generation + 1,
    parentIds: [parent.id],
    backboneModel: parent.backboneModel,
    promptDirectives: mergedDirectives,
    routingWeights: nextWeights,
    verificationFlags: mergedFlags,
    // ADR-0045: never fabricate higher fitness before executing the mutated scaffold.
    taskScores: { ...parent.taskScores },
    fitness: meanScore(parent.taskScores),
  };
}

/** Records real measured evaluation scores after executing a mutated or hybridized scaffold. */
export function applyExecutedScores(
  genome: ScaffoldGenome,
  observedTaskScores: Readonly<Record<string, number>>,
): ScaffoldGenome {
  const merged: Record<string, number> = { ...genome.taskScores };
  for (const [cat, score] of Object.entries(observedTaskScores)) {
    if (Number.isFinite(score)) merged[cat] = round2(Math.max(0, Math.min(100, score)));
  }
  return { ...genome, taskScores: merged, fitness: meanScore(merged) };
}

/**
 * MGM cross-lineage hybridization: combines winning task-category routing weights,
 * prompt directives, and verification flags from two distinct archive lineages.
 */
export function crossLineageHybridize(
  primary: ScaffoldGenome,
  donor: ScaffoldGenome,
): ScaffoldGenome {
  const allCats = new Set([...Object.keys(primary.taskScores), ...Object.keys(donor.taskScores)]);
  const taskScores: Record<string, number> = {};
  const routingWeights: Record<string, number> = {};
  for (const cat of allCats) {
    const ps = primary.taskScores[cat] ?? 0;
    const ds = donor.taskScores[cat] ?? 0;
    // Conservative baseline (mean of parents) until executed on real holdout tasks.
    taskScores[cat] = round2((ps + ds) / 2);
    const pw = primary.routingWeights[cat] ?? 0.5;
    const dw = donor.routingWeights[cat] ?? 0.5;
    routingWeights[cat] = ps >= ds ? pw : dw;
  }
  const gen = Math.max(primary.generation, donor.generation) + 1;
  return {
    id: `hyb-${primary.lineageId}x${donor.lineageId}-g${gen}`,
    lineageId: `${primary.lineageId}x${donor.lineageId}`,
    generation: gen,
    parentIds: [primary.id, donor.id],
    backboneModel: primary.backboneModel,
    promptDirectives: [...new Set([...primary.promptDirectives, ...donor.promptDirectives])].slice(
      -12,
    ),
    routingWeights,
    verificationFlags: [...new Set([...primary.verificationFlags, ...donor.verificationFlags])],
    taskScores,
    fitness: meanScore(taskScores),
  };
}

/**
 * Verifies cross-backbone transferability across distinct model families
 * so promoted scaffolds generalize beyond a single LLM provider.
 */
export function verifyCrossBackboneTransfer(
  evals: readonly CrossBackboneEval[],
  minFamilies = 2,
  minPassPct = 70,
): TransferVerdict {
  const byFamily = new Map<string, number[]>();
  for (const e of evals) {
    if (e.sampleCount <= 0) continue;
    const list = byFamily.get(e.backboneFamily) ?? [];
    list.push(e.passRatePct);
    byFamily.set(e.backboneFamily, list);
  }
  const families = [...byFamily.keys()].sort(byCodeUnit);
  if (families.length < minFamilies) {
    return {
      transferred: false,
      familiesTested: families,
      minFamilyPassPct: 0,
      avgPassPct: 0,
      reason: `insufficient backbone diversity (${families.length}/${minFamilies} families)`,
    };
  }
  const avgs = families.map((f) => {
    const arr = byFamily.get(f) ?? [];
    return arr.reduce((s, v) => s + v, 0) / Math.max(1, arr.length);
  });
  const minFamilyPassPct = round2(Math.min(...avgs));
  const avgPassPct = round2(avgs.reduce((s, v) => s + v, 0) / avgs.length);
  const transferred = minFamilyPassPct >= minPassPct;
  return {
    transferred,
    familiesTested: families,
    minFamilyPassPct,
    avgPassPct,
    reason: transferred
      ? `transferred across ${families.join(", ")} (min=${minFamilyPassPct}%, avg=${avgPassPct}%)`
      : `transfer blocked: weakest family ${minFamilyPassPct}% < ${minPassPct}%`,
  };
}

export function runMgmEvolutionCycle(
  archive: readonly ScaffoldGenome[],
  trajectories: readonly TrajectoryFailure[],
  transferEvals: readonly CrossBackboneEval[],
  mode: "mgm" | "hybrid" = "mgm",
): MgmEvolutionReport {
  const parents = selectArchiveParents(archive, 4);
  const offspring: ScaffoldGenome[] = [];
  if (parents[0] && trajectories.length > 0) {
    offspring.push(reactionNormMutate(parents[0], trajectories));
  }
  const distinctDonor = parents.find((p) => p.lineageId !== parents[0]?.lineageId);
  if (parents[0] && distinctDonor) {
    offspring.push(crossLineageHybridize(parents[0], distinctDonor));
  }
  const bestOffspring =
    [...offspring].sort((a, b) => b.fitness - a.fitness)[0] ?? parents[0] ?? null;
  const candidateEvals = bestOffspring
    ? transferEvals.filter((e) => e.genomeId === bestOffspring.id || e.genomeId === "candidate")
    : [];
  const transferGate = verifyCrossBackboneTransfer(candidateEvals);
  const lineages = [...new Set([...archive, ...offspring].map((g) => g.lineageId))].sort(
    byCodeUnit,
  );
  return {
    mode,
    archiveSize: archive.length + offspring.length,
    lineages,
    selectedParents: parents.map((p) => p.id),
    offspring,
    transferGate,
    promotedGenomeId: transferGate.transferred && bestOffspring ? bestOffspring.id : null,
  };
}

export function renderMgmEvolutionReport(report: MgmEvolutionReport): string {
  const lines = [
    `Shipwright MGM Scaffold Evolution (mode=${report.mode}, archive=${report.archiveSize}, lineages=${report.lineages.length})`,
    `Selected parents: ${report.selectedParents.join(", ") || "none"}`,
  ];
  for (const child of report.offspring) {
    lines.push(
      `  [offspring] ${child.id} (gen=${child.generation}, fitness=${child.fitness}, parents=${child.parentIds.join("+")}, flags=${child.verificationFlags.join(",") || "none"})`,
    );
  }
  lines.push(`Cross-backbone transfer gate: ${report.transferGate.reason}`);
  lines.push(`Promoted genome: ${report.promotedGenomeId ?? "none (held in shadow archive)"}`);
  return lines.join("\n");
}
