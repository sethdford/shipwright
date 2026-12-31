/**
 * Adapter for `shipwright retro`: reads the run history and writes reports atomically
 * via NodeArtifactStore (100% F5-compliant: no ad-hoc JSON writes).
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { RetroEvent, RetroStore } from "../../contexts/learning";
import { byCodeUnit } from "../../shared/kernel/order";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { lessonRepo } from "../delivery/run-lessons";
import { resolvePaths } from "../paths";
import { NodeArtifactStore } from "../state/node-artifact-store";
import { RunHistoryReader } from "../state/run-history-reader";

export class RetroHistoryStore implements RetroStore {
  private readonly home: string;
  private readonly artifacts = new NodeArtifactStore();

  constructor(
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly runner: ProcessRunner,
    private readonly cwd: string,
  ) {
    this.home = resolvePaths(env).home;
  }

  repoName(): Promise<string | undefined> {
    return lessonRepo(this.runner, this.cwd).catch(() => undefined);
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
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
}
