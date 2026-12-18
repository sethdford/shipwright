/** Filesystem adapter for `shipwright hygiene` (F5-compliant via NodeArtifactStore). */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  countHardcodedFallbacks,
  type HygienePort,
  type HygieneScanCounts,
} from "../../contexts/platform";
import { NodeArtifactStore } from "../state/node-artifact-store";

function countPackageDependencies(root: string): number {
  const pkgPath = join(root, "package.json");
  if (!existsSync(pkgPath)) return 0;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return (
      Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length
    );
  } catch {
    return 0;
  }
}

export class FsHygienePort implements HygienePort {
  private readonly artifacts = new NodeArtifactStore();

  constructor(private readonly getRepoDir: () => string) {}

  async repoRoot(): Promise<string> {
    return this.getRepoDir();
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  async scanCounts(): Promise<HygieneScanCounts> {
    const root = this.getRepoDir();
    const scriptsDir = join(root, "scripts");
    let scripts = 0;
    let tests = 0;
    let namingIssues = 0;
    const sources: string[] = [];
    if (existsSync(scriptsDir)) {
      for (const f of readdirSync(scriptsDir)) {
        if (!f.endsWith(".sh")) continue;
        if (f.endsWith("-test.sh")) tests += 1;
        else scripts += 1;
        if (/[A-Z\s]/.test(f)) namingIssues += 1;
        if (sources.length < 25) {
          try {
            sources.push(readFileSync(join(scriptsDir, f), "utf8"));
          } catch {
            // skip unreadable
          }
        }
      }
    }
    return {
      scripts,
      tests,
      namingIssues,
      deadCandidates: 0,
      dependencies: countPackageDependencies(root),
      hardcodedFallbacks: countHardcodedFallbacks(sources),
    };
  }

  async writeReportFile(relPath: string, content: string): Promise<string> {
    const full = join(this.getRepoDir(), relPath);
    await this.artifacts.write(full, content);
    return full;
  }
}
