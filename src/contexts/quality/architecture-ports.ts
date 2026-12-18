/** Ports for `shipwright architecture` (F2 — application depends on ports only). */
import type { ArchitectureModel, RepoSnapshot } from "./domain/architecture";

export interface ArchitecturePort {
  isEnabled(repoRoot?: string): Promise<boolean>;
  repoHash(repoRoot?: string): Promise<string>;
  defaultModelPath(repoRoot?: string): Promise<string>;
  scanRepo(repoRoot?: string): Promise<RepoSnapshot>;
  readModel(modelFile: string): Promise<ArchitectureModel | null>;
  writeModel(modelFile: string, jsonText: string): Promise<void>;
  nowIso(): string;
  emitArchitectureEvent(
    type: string,
    ts: string,
    fields: Readonly<Record<string, string | number>>,
    lineText: string,
  ): Promise<void>;
}
