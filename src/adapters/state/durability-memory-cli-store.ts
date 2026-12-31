/** F5-compliant Durability-backed adapter for `shipwright memory`. */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  type CaptureInputs,
  detectProjectPatterns,
  emptyRepoMemory,
  type FailureMemoryEntry,
  type GlobalMemorySnapshot,
  type LessonFileCounts,
  type MemoryCliPort,
  type ProjectPatterns,
  type RepoIdentity,
  type RepoMemorySnapshot,
} from "../../contexts/learning";
import type { Durability } from "../../shared/kernel/durability";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { readLessonFiles, writeLessonFiles } from "../delivery/lesson-files";
import { lessonRepo, readRunLessons } from "../delivery/run-lessons";
import { DurabilityMemoryStore } from "./durability-memory-store";
import { withStateLease } from "./state-lease";

const GLOBAL_RUN_ID = "learning:memory:global";
const repoRunId = (hash: string) => `learning:memory:repo:${hash}`;

function sha12(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

function repoNameFromRemote(remote: string, cwd: string): string {
  const m = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(remote.trim());
  return m?.[1] ?? basename(cwd);
}

function readOptionalText(path: string): string {
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  } catch {
    return "";
  }
}

function readLegacyRepoSnapshot(legacyDir: string, identity: RepoIdentity): RepoMemorySnapshot {
  const base = emptyRepoMemory(identity.repoHash, identity.repoName);
  const dir = join(legacyDir, "memory", identity.repoHash);
  if (!existsSync(dir)) return base;
  let patterns = base.patterns;
  let failures: readonly FailureMemoryEntry[] = [];
  const pRaw = readOptionalText(join(dir, "patterns.json"));
  if (pRaw) {
    try {
      patterns = JSON.parse(pRaw) as ProjectPatterns;
    } catch {
      // ignore malformed legacy patterns
    }
  }
  const fRaw = readOptionalText(join(dir, "failures.json"));
  if (fRaw) {
    try {
      const parsed = JSON.parse(fRaw) as { failures?: FailureMemoryEntry[] };
      if (Array.isArray(parsed.failures)) failures = parsed.failures;
    } catch {
      // ignore malformed legacy failures
    }
  }
  return { ...base, patterns, failures };
}

export class DurabilityMemoryCliStore implements MemoryCliPort {
  private readonly lessonsStore: DurabilityMemoryStore;
  private readonly legacyDir: string;

  constructor(
    private readonly durability: Durability,
    private readonly runner: ProcessRunner,
    private readonly cwd: () => string,
    homeDir: string,
    readonly agent: MemoryCliPort["agent"],
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.lessonsStore = new DurabilityMemoryStore(durability, () => this.clock().toISOString());
    this.legacyDir = join(homeDir, ".shipwright");
  }

  now(): Date {
    return this.clock();
  }

  async repoIdentity(): Promise<RepoIdentity> {
    const dir = this.cwd();
    const remoteRes = await this.runner.run({
      argv: ["git", "-C", dir, "remote", "get-url", "origin"],
      timeoutMs: 5_000,
    });
    const remote = remoteRes.exitCode === 0 ? remoteRes.stdout.trim() : "";
    const seed = remote || resolve(dir);
    return { repoHash: sha12(seed), repoName: repoNameFromRemote(remote, dir) };
  }

  async loadRepoMemory(identity: RepoIdentity): Promise<RepoMemorySnapshot> {
    const entries = await this.durability.journal.read(repoRunId(identity.repoHash));
    // An unreadable memory must not look empty: the next save would overwrite it.
    if (!entries.ok) throw new Error(entries.error.message);
    if (entries.value.length > 0) {
      const last = entries.value.at(-1);
      if (last?.type === "memory.cleared")
        return emptyRepoMemory(identity.repoHash, identity.repoName);
      if (last?.type === "memory.snapshot") {
        return last.data as unknown as RepoMemorySnapshot;
      }
    }
    return readLegacyRepoSnapshot(this.legacyDir, identity);
  }

  async saveRepoMemory(snapshot: RepoMemorySnapshot): Promise<Result<void, AdapterError>> {
    return withStateLease(this.durability, repoRunId(snapshot.repo_hash), async (fence) => {
      const res = await this.durability.journal.append(fence, {
        at: this.clock().toISOString(),
        type: "memory.snapshot",
        data: snapshot as unknown as Readonly<Record<string, unknown>>,
      });
      return res.ok
        ? ok(undefined)
        : err({
            kind: res.error.kind === "transient" ? "transient" : "failed",
            message: res.error.message,
          });
    });
  }

  async clearRepoMemory(repoHash: string): Promise<Result<void, AdapterError>> {
    return withStateLease(this.durability, repoRunId(repoHash), async (fence) => {
      const res = await this.durability.journal.append(fence, {
        at: this.clock().toISOString(),
        type: "memory.cleared",
        data: { repoHash },
      });
      return res.ok
        ? ok(undefined)
        : err({
            kind: res.error.kind === "transient" ? "transient" : "failed",
            message: res.error.message,
          });
    });
  }

  async loadGlobalMemory(): Promise<GlobalMemorySnapshot> {
    const entries = await this.durability.journal.read(GLOBAL_RUN_ID);
    // An unreadable memory must not look empty: the next save would overwrite it.
    if (!entries.ok) throw new Error(entries.error.message);
    if (entries.value.length > 0) {
      const last = entries.value.at(-1);
      if (last?.type === "memory.global") return last.data as unknown as GlobalMemorySnapshot;
    }
    const raw = readOptionalText(join(this.legacyDir, "memory", "global.json"));
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as GlobalMemorySnapshot;
        if (Array.isArray(parsed.common_patterns)) return parsed;
      } catch {
        // ignore
      }
    }
    return { common_patterns: [] };
  }

  async saveGlobalMemory(snapshot: GlobalMemorySnapshot): Promise<Result<void, AdapterError>> {
    return withStateLease(this.durability, GLOBAL_RUN_ID, async (fence) => {
      const res = await this.durability.journal.append(fence, {
        at: this.clock().toISOString(),
        type: "memory.global",
        data: snapshot as unknown as Readonly<Record<string, unknown>>,
      });
      return res.ok
        ? ok(undefined)
        : err({
            kind: res.error.kind === "transient" ? "transient" : "failed",
            message: res.error.message,
          });
    });
  }

  async detectProjectPatterns(): Promise<ProjectPatterns> {
    const dir = this.cwd();
    const pkgRaw = readOptionalText(join(dir, "package.json")) || null;
    let files: string[] = [];
    try {
      files = readdirSync(dir);
    } catch {
      files = [];
    }
    return detectProjectPatterns(pkgRaw, files);
  }

  async readCaptureInputs(
    stateFile: string,
    artifactsDir: string,
  ): Promise<Result<CaptureInputs, AdapterError>> {
    const dir = this.cwd();
    const artPath = resolve(dir, artifactsDir);
    const missing: string[] = [];
    let stateText = "";
    try {
      stateText = readFileSync(resolve(dir, stateFile), "utf8");
    } catch {
      missing.push(`State file not found or not readable: ${stateFile}`);
    }
    try {
      readdirSync(artPath);
    } catch {
      missing.push(`Artifacts folder not found or not readable: ${artifactsDir}`);
    }
    if (missing.length > 0) return err({ kind: "not_found", message: missing.join("\n") });
    // The logs inside the folder are optional: a run need not have written any.
    const errorRaw = readOptionalText(join(artPath, "error-log.jsonl"));
    return ok({
      stateText,
      testLogText: readOptionalText(join(artPath, "test-results.log")),
      reviewText: readOptionalText(join(artPath, "review.md")),
      errorLogLines: errorRaw ? errorRaw.split("\n").filter(Boolean) : [],
    });
  }

  async readTextFile(path: string): Promise<Result<string, AdapterError>> {
    try {
      const resolved = resolve(this.cwd(), path);
      return ok(readFileSync(resolved, "utf8"));
    } catch {
      return err({ kind: "not_found", message: `File not found: ${path}` });
    }
  }

  async listFactoryLessons() {
    // Until ADR-0048 the pipeline stored the raw text of every failed run here as a lesson.
    const isRunNoise = (id: string) => id.startsWith("pipeline:");
    return (await this.lessonsStore.listLessons()).filter((l) => !isRunNoise(l.id));
  }

  saveRunLessons = (folder: string) => this.withLessonFiles(writeLessonFiles, folder);
  loadRunLessons = (folder: string) => this.withLessonFiles(readLessonFiles, folder);

  private async withLessonFiles(
    act: typeof writeLessonFiles,
    folder: string,
  ): Promise<Result<LessonFileCounts, AdapterError>> {
    try {
      const repo = await lessonRepo(this.runner, this.cwd());
      return ok(await act(this.durability, repo, resolve(this.cwd(), folder)));
    } catch (cause) {
      return err({ kind: "failed", message: String(cause) });
    }
  }

  async runLessonRecords() {
    return readRunLessons(this.durability, await lessonRepo(this.runner, this.cwd()));
  }
}
