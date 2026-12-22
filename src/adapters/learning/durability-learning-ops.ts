/**
 * Durable adapter for `shipwright retro` and `shipwright optimize`.
 * Persists outcomes in Durability journal and writes formatted artifacts atomically
 * via NodeArtifactStore (100% F5-compliant: no ad-hoc JSON writes).
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { OptimizeStore, OutcomeRecord, RetroEvent, RetroStore } from "../../contexts/learning";
import type { Durability } from "../../shared/kernel/durability";
import { byCodeUnit } from "../../shared/kernel/order";
import { resolvePaths } from "../paths";
import { NodeArtifactStore } from "../state/node-artifact-store";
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

  private eventsPath(): string {
    return this.env.EVENTS_FILE || join(this.home, ".shipwright", "events.jsonl");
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
    return readJsonlLines<RetroEvent & Record<string, unknown>>(this.eventsPath());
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
    const fromDb = journalRes.ok
      ? journalRes.value.map((e) => e.data as unknown as OutcomeRecord)
      : [];
    const legacyPath = this.env.OUTCOMES_FILE || join(this.optDir(), "outcomes.jsonl");
    const fromFile = readJsonlLines<OutcomeRecord>(legacyPath);
    return [...fromFile, ...fromDb];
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
