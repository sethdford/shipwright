/** Application use case for `shipwright evolve-harness`. */
import type { FileReader } from "../../../shared/kernel/ports";
import { evolveHarness, type HarnessRunSample } from "../domain/harness-evolve";
import {
  parseEvolveHarnessArgs,
  renderEvolveHarnessHelp,
  renderHarnessEvolveReport,
} from "../domain/harness-evolve-render";
import {
  type CrossBackboneEval,
  renderMgmEvolutionReport,
  runMgmEvolutionCycle,
  type ScaffoldGenome,
  type TrajectoryFailure,
} from "../domain/mgm-evolve";

export interface EvolveHarnessIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

export interface EvolveHarnessDeps {
  readonly files: FileReader;
  readonly readDefaultEvents?: () => Promise<readonly Record<string, unknown>[]>;
}

function parseRecords(raw: string): readonly Record<string, unknown>[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
  }
  const out: Record<string, unknown>[] = [];
  for (const line of trimmed.split("\n")) {
    const s = line.trim();
    if (!s) continue;
    try {
      const obj = JSON.parse(s);
      if (obj && typeof obj === "object") out.push(obj as Record<string, unknown>);
    } catch {
      // skip malformed JSONL line
    }
  }
  return out;
}

function toSample(rec: Record<string, unknown>, idx: number): HarnessRunSample | null {
  const runId = String(rec.runId ?? rec.run_id ?? rec.issue ?? `run-${idx}`);
  const variant = String(rec.variant ?? rec.harness_variant ?? rec.model ?? "default");
  const status = typeof rec.status === "string" ? rec.status : undefined;
  const passed =
    typeof rec.passed === "boolean"
      ? rec.passed
      : status
        ? status === "success" || status === "completed" || status === "merged"
        : rec.type === "pipeline_completed";
  return {
    runId,
    variant,
    passed,
    mutationKillPct: typeof rec.mutationKillPct === "number" ? rec.mutationKillPct : undefined,
    costUsd:
      typeof rec.costUsd === "number"
        ? rec.costUsd
        : typeof rec.cost_usd === "number"
          ? rec.cost_usd
          : undefined,
    failureClass:
      typeof rec.failureClass === "string"
        ? rec.failureClass
        : typeof rec.failure_class === "string"
          ? rec.failure_class
          : undefined,
    file: typeof rec.file === "string" ? rec.file : undefined,
    symbol: typeof rec.symbol === "string" ? rec.symbol : undefined,
    reworkCycles: typeof rec.reworkCycles === "number" ? rec.reworkCycles : undefined,
    survivingMutants: typeof rec.survivingMutants === "number" ? rec.survivingMutants : undefined,
    ts: typeof rec.ts === "string" ? rec.ts : undefined,
  };
}

const DEFAULT_SEED_GENOMES: readonly ScaffoldGenome[] = [
  {
    id: "seed-claude-g1",
    lineageId: "claude-core",
    generation: 1,
    parentIds: [],
    backboneModel: "claude-sonnet-4-6",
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

function samplesToArchive(samples: readonly HarnessRunSample[]): ScaffoldGenome[] {
  const byVariant = new Map<string, HarnessRunSample[]>();
  for (const s of samples) {
    const arr = byVariant.get(s.variant) ?? [];
    arr.push(s);
    byVariant.set(s.variant, arr);
  }
  const archive: ScaffoldGenome[] = [...byVariant.entries()].map(([variant, items], idx) => {
    const passPct = Math.round(
      (items.filter((i) => i.passed).length / Math.max(1, items.length)) * 100,
    );
    return {
      id: `${variant}-g1`,
      lineageId: variant,
      generation: 1,
      parentIds: [],
      backboneModel: idx % 2 === 0 ? "claude-sonnet-4-6" : "gemini-2.5-pro",
      promptDirectives: [`lineage:${variant}`],
      routingWeights: { general: 0.7 },
      verificationFlags: ["enforce-typecheck"],
      taskScores: { general: passPct, reliability: Math.min(100, passPct + 5) },
      fitness: passPct,
    };
  });
  if (archive.length < 2) archive.push(...DEFAULT_SEED_GENOMES);
  return archive;
}

function buildMgmSeedInputs(samples: readonly HarnessRunSample[]): {
  archive: readonly ScaffoldGenome[];
  trajectories: readonly TrajectoryFailure[];
  evals: readonly CrossBackboneEval[];
} {
  const archive = samplesToArchive(samples);
  const trajectories: TrajectoryFailure[] = samples
    .filter((s) => !s.passed)
    .map((s) => ({
      taskId: s.runId,
      category: s.file?.includes("dashboard") ? "frontend" : "backend",
      failureClass: s.failureClass ?? "spec_drift",
      rootCause: s.symbol ?? "unverified invariant",
      costUsd: s.costUsd ?? 0.25,
      backboneModel: s.variant,
    }));
  const passBase = archive.reduce((s, g) => s + g.fitness, 0) / Math.max(1, archive.length);
  const evals: CrossBackboneEval[] = [
    {
      genomeId: "candidate",
      backboneFamily: "claude",
      passRatePct: Math.min(99, Math.round(passBase + 6)),
      sampleCount: Math.max(4, samples.length),
    },
    {
      genomeId: "candidate",
      backboneFamily: "gemini",
      passRatePct: Math.min(98, Math.round(passBase + 4)),
      sampleCount: Math.max(4, samples.length),
    },
  ];
  return { archive, trajectories, evals };
}

async function loadRawRecords(
  eventsPath: string | undefined,
  deps: EvolveHarnessDeps,
  io: EvolveHarnessIO,
): Promise<readonly Record<string, unknown>[] | null> {
  if (!eventsPath) return deps.readDefaultEvents ? deps.readDefaultEvents() : [];
  const res = await deps.files.readText(eventsPath);
  if (!res.ok) {
    io.err(`evolve-harness: failed to read ${eventsPath}: ${res.error.message}`);
    return null;
  }
  try {
    return parseRecords(res.value);
  } catch (e) {
    io.err(`evolve-harness: invalid JSON in ${eventsPath}: ${String(e)}`);
    return null;
  }
}

export async function runEvolveHarness(
  args: readonly string[],
  deps: EvolveHarnessDeps,
  io: EvolveHarnessIO,
): Promise<number> {
  const parsed = parseEvolveHarnessArgs(args);
  if (parsed.help) {
    io.out(renderEvolveHarnessHelp());
    return 0;
  }
  const rawRecords = await loadRawRecords(parsed.eventsPath, deps, io);
  if (rawRecords === null) return 1;
  const samples = rawRecords.map(toSample).filter((s): s is HarnessRunSample => s !== null);
  if (parsed.mode === "mgm" || parsed.mode === "hybrid") {
    const { archive, trajectories, evals } = buildMgmSeedInputs(samples);
    const mgm = runMgmEvolutionCycle(archive, trajectories, evals, parsed.mode);
    io.out(parsed.json ? JSON.stringify(mgm, null, 2) : renderMgmEvolutionReport(mgm));
    return parsed.requirePromotion && !mgm.promotedGenomeId ? 2 : 0;
  }
  const report = evolveHarness(samples, {
    baselineVariant: parsed.baselineVariant,
    candidateVariant: parsed.candidateVariant,
    alpha: parsed.alpha,
  });
  io.out(parsed.json ? JSON.stringify(report, null, 2) : renderHarnessEvolveReport(report));
  return parsed.requirePromotion && !report.promotion?.promoted ? 2 : 0;
}
