/** Filesystem adapter for `shipwright hygiene` (F5-compliant via NodeArtifactStore). */
import { join } from "node:path";
import type { HygienePort } from "../../contexts/platform";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { NodeArtifactStore } from "../state/node-artifact-store";
import { trackedFiles } from "./tracked-files";

export class FsHygienePort implements HygienePort {
  private readonly artifacts = new NodeArtifactStore();

  constructor(
    private readonly runner: ProcessRunner,
    private readonly getRepoDir: () => string,
  ) {}

  repoRoot(): string {
    return this.getRepoDir();
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  trackedFiles() {
    return trackedFiles(this.runner, this.getRepoDir());
  }

  async writeReportFile(relPath: string, content: string): Promise<string> {
    const full = join(this.getRepoDir(), relPath);
    await this.artifacts.write(full, content);
    return full;
  }
}
