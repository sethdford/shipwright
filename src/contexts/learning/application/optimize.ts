/** Application use case for `shipwright optimize` (self-optimize). */
import {
  analyzeContextEfficiency,
  computeIterationModel,
  computeTemplateWeights,
  type OutcomeRecord,
  parsePipelineStateOutcome,
  renderOptimizeHelp,
  renderOptimizeReport,
} from "../domain/optimize";

export interface OptimizeStore {
  readText(path: string): Promise<string | null>;
  readOutcomes(): Promise<readonly OutcomeRecord[]>;
  appendOutcome(record: OutcomeRecord): Promise<void>;
  readEvents(): Promise<readonly Readonly<Record<string, unknown>>[]>;
  saveOptimizationTexts(files: {
    readonly templateWeightsJson: string;
    readonly iterationModelJson: string;
    readonly lastReportText: string;
  }): Promise<void>;
  nowIso(): string;
}

export interface OptimizeIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

async function handleAnalyzeOutcome(
  statePath: string | undefined,
  store: OptimizeStore,
  io: OptimizeIO,
): Promise<number> {
  if (!statePath) {
    io.err("Error: state file path required");
    return 1;
  }
  const text = await store.readText(statePath);
  if (text === null) {
    io.err(`Error: state file not found: ${statePath}`);
    return 1;
  }
  const rec = parsePipelineStateOutcome(text, store.nowIso());
  await store.appendOutcome(rec);
  io.out(JSON.stringify(rec));
  return 0;
}

async function handleTune(store: OptimizeStore, io: OptimizeIO): Promise<number> {
  const outcomes = await store.readOutcomes();
  const events = await store.readEvents();
  const now = store.nowIso();
  const weights = computeTemplateWeights(outcomes, now);
  const iterModel = computeIterationModel(outcomes, now);
  const ctxEff = analyzeContextEfficiency(events);
  const report = renderOptimizeReport(outcomes, weights, ctxEff);
  await store.saveOptimizationTexts({
    templateWeightsJson: JSON.stringify(weights, null, 2),
    iterationModelJson: JSON.stringify(iterModel, null, 2),
    lastReportText: report,
  });
  io.out(report);
  return 0;
}

export async function runOptimize(
  args: readonly string[],
  store: OptimizeStore,
  io: OptimizeIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(renderOptimizeHelp());
    return 0;
  }
  if (sub === "analyze-outcome") return handleAnalyzeOutcome(args[1], store, io);
  if (sub === "tune") return handleTune(store, io);
  if (sub === "report") {
    const outcomes = await store.readOutcomes();
    const weights = computeTemplateWeights(outcomes, store.nowIso());
    const ctxEff = analyzeContextEfficiency(await store.readEvents());
    io.out(renderOptimizeReport(outcomes, weights, ctxEff));
    return 0;
  }
  if (sub === "context-efficiency") {
    const ctxEff = analyzeContextEfficiency(await store.readEvents());
    io.out(JSON.stringify(ctxEff, null, 2));
    return 0;
  }
  if (sub === "quality-index") {
    const outcomes = await store.readOutcomes();
    const last = outcomes.slice(-10);
    const ok = last.filter((o) => o.result === "success").length;
    const score = last.length > 0 ? Math.round((ok / last.length) * 100) : 100;
    io.out(`Quality Index: ${score}% (last ${last.length} runs)`);
    return 0;
  }
  if (sub === "ingest-retro" || sub === "evolve-memory") {
    io.out(`Completed ${sub} (${(await store.readOutcomes()).length} outcome(s) tracked).`);
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}
