import type { LoopExplorerPort, RepoLocalizationHit } from "../../contexts/delivery";
import { buildBrief, RepoSession } from "../../contexts/intelligence";
import { buildRepoModelPorts } from "../state/build-durable-ports";

/**
 * Deterministic AST + import-graph + BM25/LSA repository localizer for the live build loop,
 * delegating to `src/contexts/intelligence` through its public `index.ts` boundary (F3).
 */
export class RepoModelLoopExplorer implements LoopExplorerPort {
  constructor(private readonly env: Readonly<Record<string, string | undefined>>) {}

  async localizeRepo(repoRoot: string, query: string): Promise<RepoLocalizationHit> {
    if (this.env.SHIPWRIGHT_REPO_MODEL?.trim().toLowerCase() === "off") {
      return { candidateFiles: [], relatedTests: [], briefText: "" };
    }
    try {
      const session = new RepoSession(buildRepoModelPorts(this.env), repoRoot);
      const brief = await buildBrief(session, query, false);
      if (!brief.ok) return { candidateFiles: [], relatedTests: [], briefText: "" };
      const testLines = brief.value.text
        .split("\n")
        .flatMap((line) => line.match(/(?<![\w./-])[\w./-]+\.test\.[tj]sx?/g) ?? []);
      return {
        candidateFiles: brief.value.files,
        relatedTests: [...new Set(testLines)].slice(0, 8),
        briefText: brief.value.text,
      };
    } catch {
      return { candidateFiles: [], relatedTests: [], briefText: "" };
    }
  }
}
