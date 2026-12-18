/** F5-compliant adapter for `shipwright architecture` using NodeArtifactStore and Durability RunJournal. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { ArchitectureModel, ArchitecturePort, RepoSnapshot } from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { resolvePaths } from "../paths";
import { NodeArtifactStore } from "../state/node-artifact-store";
import { appendStateEntry } from "../state/state-lease";

const ARCH_STREAM = "quality:architecture";
const SOURCE_EXTS = new Set([".ts", ".js", ".py", ".go", ".rs", ".sh"]);
const MANIFESTS = ["package.json", "Cargo.toml", "go.mod", "pyproject.toml"] as const;

function collectSourceFiles(root: string, dir: string, depth: number, out: string[]): void {
  if (depth > 3 || out.length >= 50 || !existsSync(dir)) return;
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === ".git" || ent.name === "node_modules") continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        collectSourceFiles(root, full, depth + 1, out);
      } else if (ent.isFile()) {
        const dot = ent.name.lastIndexOf(".");
        if (dot >= 0 && SOURCE_EXTS.has(ent.name.slice(dot))) {
          out.push(relative(root, full));
          if (out.length >= 50) return;
        }
      }
    }
  } catch {
    /* ignore unreadable dir */
  }
}

export class FsArchitecturePort implements ArchitecturePort {
  private readonly artifacts = new NodeArtifactStore();
  private readonly home: string;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly cwd: () => string,
  ) {
    this.home = resolvePaths(env).home;
  }

  private resolveRepoRoot(repoRoot?: string): string {
    return repoRoot || this.env.REPO_DIR || this.cwd();
  }

  private eventsFile(): string {
    return join(this.home, ".shipwright", "events.jsonl");
  }

  async isEnabled(repoRoot?: string): Promise<boolean> {
    const configPath = join(this.resolveRepoRoot(repoRoot), ".claude", "daemon-config.json");
    if (!existsSync(configPath)) return false;
    try {
      const parsed = JSON.parse(readFileSync(configPath, "utf8")) as {
        intelligence?: { architecture_enabled?: boolean };
      };
      return parsed.intelligence?.architecture_enabled === true;
    } catch {
      return false;
    }
  }

  async repoHash(repoRoot?: string): Promise<string> {
    let origin = "local";
    try {
      const r = await this.runner.run({
        argv: ["git", "config", "--get", "remote.origin.url"],
        cwd: this.resolveRepoRoot(repoRoot),
        timeoutMs: 5_000,
      });
      if (r.exitCode === 0 && r.stdout.trim()) origin = r.stdout.trim();
    } catch {
      /* fallback to local */
    }
    return createHash("sha256").update(origin).digest("hex").slice(0, 12);
  }

  async defaultModelPath(repoRoot?: string): Promise<string> {
    const hash = await this.repoHash(repoRoot);
    return join(this.home, ".shipwright", "memory", hash, "architecture.json");
  }

  async scanRepo(repoRoot?: string): Promise<RepoSnapshot> {
    const root = this.resolveRepoRoot(repoRoot);
    const files: string[] = [];
    collectSourceFiles(root, root, 0, files);
    let manifestName: string | null = null;
    let manifestText: string | null = null;
    for (const mf of MANIFESTS) {
      const p = join(root, mf);
      if (existsSync(p)) {
        manifestName = mf;
        manifestText = readFileSync(p, "utf8").split("\n").slice(0, 50).join("\n");
        break;
      }
    }
    const readmePath = join(root, "README.md");
    const readmeText = existsSync(readmePath)
      ? readFileSync(readmePath, "utf8").split("\n").slice(0, 100).join("\n")
      : null;
    return { files, manifestName, manifestText, readmeText };
  }

  async readModel(modelFile: string): Promise<ArchitectureModel | null> {
    const res = await this.artifacts.read(modelFile);
    if (!res.ok) return null;
    try {
      return JSON.parse(res.value) as ArchitectureModel;
    } catch {
      return null;
    }
  }

  async writeModel(modelFile: string, jsonText: string): Promise<void> {
    mkdirSync(dirname(modelFile), { recursive: true });
    await this.artifacts.write(modelFile, jsonText);
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  async emitArchitectureEvent(
    type: string,
    ts: string,
    fields: Readonly<Record<string, string | number>>,
    lineText: string,
  ): Promise<void> {
    await appendStateEntry(this.durability, ARCH_STREAM, type, ts, fields);
    const prev = await this.artifacts.read(this.eventsFile());
    await this.artifacts.write(this.eventsFile(), `${prev.ok ? prev.value : ""}${lineText}`);
  }
}
