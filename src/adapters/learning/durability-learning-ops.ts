/**
 * Durable adapter for `shipwright retro` and `shipwright optimize`.
 * Persists outcomes in Durability journal and writes formatted artifacts atomically
 * via NodeArtifactStore (100% F5-compliant: no ad-hoc JSON writes).
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type OptimizeStore,
  type OutcomeRecord,
  outcomesOfRuns,
  type RetroEvent,
  type RetroStore,
} from "../../contexts/learning";
import type { Durability } from "../../shared/kernel/durability";
import { byCodeUnit } from "../../shared/kernel/order";
import { summarizeRuns } from "../../shared/kernel/run-summary";
import { resolvePaths } from "../paths";
import { NodeArtifactStore } from "../state/node-artifact-store";
import { RunHistoryReader } from "../state/run-history-reader";
import { appendStateEntry } from "../state/state-lease";

const OUTCOMES_STREAM = "learning:optimize-outcomes";

function readJsonlLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const out: T[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t) as T);
    } catch {
      // skip malformed line
    }
  }
  return out;
}

export class DurabilityLearningOpsStore implements RetroStore, OptimizeStore {
  private readonly home: string;
  private readonly artifacts = new NodeArtifactStore();

  constructor(
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
  ) {
    this.home = resolvePaths(env).home;
  }

  private optDir(): string {
    return this.env.OPTIMIZATION_DIR || join(this.home, ".shipwright", "optimization");
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  async readText(path: string): Promise<string | null> {
    const res = await this.artifacts.read(path);
    return res.ok ? res.value : null;
  }

  async readEvents(): Promise<readonly (RetroEvent & Readonly<Record<string, unknown>>)[]> {
    return RunHistoryReader.fromEnv(this.env).events();
  }

  async listRetroFiles(): Promise<readonly string[]> {
    const dir = join(this.home, ".shipwright", "retros");
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .sort(byCodeUnit)
      .reverse();
  }

  async saveRetroReport(fileName: string, markdown: string): Promise<void> {
    const target = join(this.home, ".shipwright", "retros", fileName);
    await this.artifacts.write(target, markdown);
  }

  async readOutcomes(): Promise<readonly OutcomeRecord[]> {
    const journalRes = await this.durability.journal.read(OUTCOMES_STREAM);
    if (!journalRes.ok) throw new Error(journalRes.error.message);
    const fromDb = journalRes.value.map((e) => e.data as unknown as OutcomeRecord);
    const legacyPath = this.env.OUTCOMES_FILE || join(this.optDir(), "outcomes.jsonl");
    const fromFile = readJsonlLines<OutcomeRecord>(legacyPath);
    const recorded = [...fromFile, ...fromDb];
    const runs = summarizeRuns(await RunHistoryReader.fromEnv(this.env).events());
    return [...recorded, ...outcomesOfRuns(runs, recorded)];
  }

  async appendOutcome(record: OutcomeRecord): Promise<void> {
    await appendStateEntry(
      this.durability,
      OUTCOMES_STREAM,
      "outcome.recorded",
      this.nowIso(),
      record as unknown as Record<string, unknown>,
    );
  }

  async saveOptimizationTexts(files: {
    readonly templateWeightsJson: string;
    readonly iterationModelJson: string;
    readonly lastReportText: string;
  }): Promise<void> {
    const dir = this.optDir();
    const weightsPath = this.env.TEMPLATE_WEIGHTS_FILE || join(dir, "template-weights.json");
    const iterPath = this.env.ITERATION_MODEL_FILE || join(dir, "iteration-model.json");
    const reportPath = join(dir, "last-report.txt");
    await Promise.all([
      this.artifacts.write(weightsPath, files.templateWeightsJson),
      this.artifacts.write(iterPath, files.iterationModelJson),
      this.artifacts.write(reportPath, files.lastReportText),
    ]);
  }
}
