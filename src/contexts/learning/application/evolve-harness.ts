/** Application use case for `shipwright evolve-harness`. */
import type { FileReader, WorkspaceStore } from "../../../shared/kernel/ports";
import { endsRun, type RunEvent } from "../../../shared/kernel/run-history";
import { evaluateMultiVariantFdr } from "../domain/fdr-calibration";
import { evolveHarness } from "../domain/harness-evolve";
import {
  parseEvolveHarnessArgs,
  renderEvolveHarnessHelp,
  renderHarnessEvolveReport,
} from "../domain/harness-evolve-render";
import { renderMgmEvolutionReport, runMgmEvolutionCycle } from "../domain/mgm-evolve";
import {
  buildMgmInputs,
  buildObservedCrossBackboneEvals,
  inferBackboneFamily,
  loadPersistedArchive,
  type ObservedRun,
  type PersistedMgmArchive,
  persistArchive,
} from "./mgm-archive";

export { buildObservedCrossBackboneEvals, inferBackboneFamily, type PersistedMgmArchive };

export interface EvolveHarnessIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

export interface EvolveHarnessDeps {
  readonly files: FileReader;
  readonly workspace?: WorkspaceStore;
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

function failureClassFor(rec: Record<string, unknown>) {
  if (typeof rec.failureClass === "string") return rec.failureClass;
  if (typeof rec.failure_class === "string") return rec.failure_class;
  return undefined;
}

function costUsdFor(rec: Record<string, unknown>) {
  if (typeof rec.costUsd === "number") return rec.costUsd;
  if (typeof rec.cost_usd === "number") return rec.cost_usd;
  return undefined;
}

function passedFor(rec: Record<string, unknown>, status: string | undefined) {
  if (typeof rec.passed === "boolean") return rec.passed;
  if (status) return status === "success" || status === "completed" || status === "merged";
  if (typeof rec.result === "string") return rec.result === "success" || rec.result === "merged";
  return rec.type === "pipeline_completed" || rec.type === "pipeline_complete";
}

/** A sample has no `type`. In an event log only the event that ends a run stands for that run. */
const isFinishedRun = (rec: Record<string, unknown>): boolean =>
  rec.type === undefined || rec.type === "pipeline_completed" || endsRun(rec as RunEvent);

function toObservedRun(rec: Record<string, unknown>, idx: number): ObservedRun {
  const runId = String(rec.runId ?? rec.run_id ?? rec.issue ?? `run-${idx}`);
  const variant = String(rec.variant ?? rec.harness_variant ?? rec.model ?? "default");
  const backboneModel = String(
    rec.model ?? rec.backbone_model ?? rec.backboneModel ?? rec.variant ?? "default",
  );
  const status = typeof rec.status === "string" ? rec.status : undefined;
  const passed = passedFor(rec, status);
  return {
    backboneModel,
    sample: {
      runId,
      variant,
      passed,
      mutationKillPct: typeof rec.mutationKillPct === "number" ? rec.mutationKillPct : undefined,
      costUsd: costUsdFor(rec),
      failureClass: failureClassFor(rec),
      file: typeof rec.file === "string" ? rec.file : undefined,
      symbol: typeof rec.symbol === "string" ? rec.symbol : undefined,
      reworkCycles: typeof rec.reworkCycles === "number" ? rec.reworkCycles : undefined,
      survivingMutants: typeof rec.survivingMutants === "number" ? rec.survivingMutants : undefined,
      ts: typeof rec.ts === "string" ? rec.ts : undefined,
    },
  };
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
  const observations = rawRecords.filter(isFinishedRun).map(toObservedRun);
  if (parsed.mode === "mgm" || parsed.mode === "hybrid") {
    const prev = await loadPersistedArchive(deps.workspace);
    const { archive, trajectories, evals } = buildMgmInputs(observations, prev.genomes);
    const mgm = runMgmEvolutionCycle(archive, trajectories, evals, parsed.mode);
    await persistArchive(deps.workspace, archive, mgm, prev.generation);
    io.out(parsed.json ? JSON.stringify(mgm, null, 2) : renderMgmEvolutionReport(mgm));
    return parsed.requirePromotion && !mgm.promotedGenomeId ? 2 : 0;
  }
  const samples = observations.map((o) => o.sample);
  const report = evolveHarness(samples, {
    baselineVariant: parsed.baselineVariant,
    candidateVariant: parsed.candidateVariant,
    alpha: parsed.alpha,
  });
  const baseVariant = parsed.baselineVariant ?? report.promotion?.baseline ?? "baseline";
  const fdrCalibration = evaluateMultiVariantFdr(samples, baseVariant, parsed.alpha ?? 0.05);
  const output = { ...report, fdrCalibration };
  io.out(parsed.json ? JSON.stringify(output, null, 2) : renderHarnessEvolveReport(report));
  const fdrApproved =
    !report.promotion ||
    fdrCalibration.totalTested <= 1 ||
    fdrCalibration.approvedIds.includes(report.promotion.candidate);
  return parsed.requirePromotion && (!report.promotion?.promoted || !fdrApproved) ? 2 : 0;
}
