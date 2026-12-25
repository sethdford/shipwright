/** F5-compliant adapter for `shipwright context` (markdown bundle + Durability RunJournal). */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import type {
  ContextEnginePort,
  ContextFilePreview,
  ContextMemorySnapshot,
} from "../../contexts/delivery";
import { foldLessons, isRetired } from "../../contexts/learning";
import type { Durability } from "../../shared/kernel/durability";
import { byCodeUnit } from "../../shared/kernel/order";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { ok } from "../../shared/kernel/result";
import { readJsonFile } from "../files";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { DurabilityMemoryCliStore } from "../state/durability-memory-cli-store";
import { withStateLease } from "../state/state-lease";
import { commandAgent } from "./command-agent";

const CONTEXT_EVENTS_RUN = "delivery:context:events";
const PREVIEW_EXTS = new Set([".sh", ".md", ".ts", ".json"]);
const SKIP_DIRS = new Set([".git", "node_modules", ".claude"]);

function hasBinary(name: string, pathEnv: string | undefined): boolean {
  return (pathEnv ?? "")
    .split(":")
    .filter(Boolean)
    .some((d) => existsSync(join(d, name)));
}

/** What `read` finds, or undefined for a file or folder that cannot be read. */
function readable<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

function isPreview(full: string, size: number, keywords: readonly string[]): boolean {
  const lower = full.toLowerCase();
  return (
    size <= 102_400 &&
    PREVIEW_EXTS.has(full.slice(full.lastIndexOf("."))) &&
    keywords.some((kw) => lower.includes(kw))
  );
}

function walkMatchingFiles(
  root: string,
  keywords: readonly string[],
  out: string[],
  maxFiles = 3,
): void {
  const names = readable(() => readdirSync(root)) ?? [];
  for (const name of names.filter((n) => !SKIP_DIRS.has(n))) {
    if (out.length >= maxFiles) return;
    const full = join(root, name);
    const st = readable(() => statSync(full));
    if (st?.isDirectory()) walkMatchingFiles(full, keywords, out, maxFiles);
    else if (st?.isFile() && isPreview(full, st.size, keywords) && !out.includes(full)) {
      out.push(full);
    }
  }
}

function formatMergedPrList(stdout: string): string {
  const empty = "# Recent PR Outcomes\n\n(No merged PRs found or GitHub access limited)";
  const trimmed = stdout.trim();
  if (!trimmed || trimmed === "[]") return empty;
  try {
    const prs = JSON.parse(trimmed) as Array<{
      title?: string;
      additions?: number;
      deletions?: number;
      author?: { login?: string };
    }>;
    const rows = prs.map(
      (p) =>
        `${p.title ?? ""} (author: ${p.author?.login ?? "unknown"}, +${p.additions ?? 0}−${p.deletions ?? 0})`,
    );
    return `# Recent PR Outcomes\n\n## Merged PRs (last 5)\n\n${rows.join("\n")}`;
  } catch {
    return empty;
  }
}

export class FsContextEnginePort implements ContextEnginePort {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly cwd: () => string,
  ) {}

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  private repoDir(): string {
    return this.env.SHIPWRIGHT_REPO_DIR || this.cwd();
  }

  bundlePath(): string {
    return join(this.repoDir(), ".claude", "pipeline-artifacts", "context-bundle.md");
  }

  private noGithub(): boolean {
    return this.env.NO_GITHUB === "true" || this.env.NO_GITHUB === "1";
  }

  async fetchIssueGoal(issueNumber: string): Promise<string> {
    if (this.noGithub() || !hasBinary("gh", this.env.PATH)) {
      return `GitHub issue #${issueNumber} (fetch unavailable)`;
    }
    const res = await this.runner.run({
      argv: ["gh", "issue", "view", issueNumber, "--json", "title,body"],
      timeoutMs: 10_000,
    });
    if (res.exitCode !== 0 || !res.stdout.trim()) return `GitHub issue #${issueNumber}`;
    try {
      const obj = JSON.parse(res.stdout) as { title?: string; body?: string };
      return `${obj.title ?? ""}: ${obj.body ?? ""}`.trim() || `GitHub issue #${issueNumber}`;
    } catch {
      return `GitHub issue #${issueNumber}`;
    }
  }

  readLegacyGuide(): string | null {
    const p = join(this.repoDir(), "docs", "reference", "legacy-guide.md");
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  }

  readFileHotspots(): string {
    const cachePath =
      this.env.SHIPWRIGHT_INTELLIGENCE_CACHE ||
      join(this.repoDir(), ".claude", "intelligence-cache.json");
    const raw = readJsonFile(cachePath) as {
      entries?: Array<{
        result?: { results?: Array<{ file?: string; relevance?: number; summary?: string }> };
      }>;
    } | null;
    if (!raw) return "# File Hotspots\n(Intelligence cache not available)";
    const items = (raw.entries ?? [])
      .flatMap((e) => e.result?.results ?? [])
      .map((r) => `${r.file ?? ""}: ${r.relevance ?? 0}% — ${r.summary ?? ""}`)
      .filter(Boolean);
    const unique = [...new Set(items)].sort(byCodeUnit).reverse();
    const body = unique.length > 0 ? unique.join("\n") : "(No file hotspot data in cache)";
    return `# File Hotspots\n\nFrom intelligence analysis:\n\n${body}`;
  }

  async readRecentPrs(): Promise<string> {
    if (this.noGithub() || !hasBinary("gh", this.env.PATH)) {
      const note = this.noGithub()
        ? "(GitHub disabled, using git log)"
        : "(gh CLI not available, using git log)";
      const git = await this.runner.run({
        argv: ["git", "-C", this.repoDir(), "log", "--oneline", "--all", "--max-count=5"],
        timeoutMs: 5_000,
      });
      const commits =
        git.exitCode === 0 && git.stdout.trim() ? git.stdout.trim() : "(no git history)";
      return `# Recent PR Outcomes\n\n${note}\n\n${commits}`;
    }
    const res = await this.runner.run({
      argv: [
        "gh",
        "pr",
        "list",
        "--state",
        "merged",
        "--limit",
        "5",
        "--json",
        "title,additions,deletions,author",
      ],
      timeoutMs: 10_000,
    });
    return res.exitCode === 0 ? formatMergedPrList(res.stdout) : formatMergedPrList("");
  }

  /** What `shipwright memory` holds for this repository, and what its runs learned (ADR-0048). */
  async readMemorySnapshot(): Promise<ContextMemorySnapshot | null> {
    const { home } = resolvePaths(this.env);
    const store = new DurabilityMemoryCliStore(
      this.durability,
      this.runner,
      () => this.repoDir(),
      home,
      commandAgent(this.env, this.runner, this.durability, "context"),
    );
    const memory = await store.loadRepoMemory(await store.repoIdentity());
    const learned = foldLessons(await store.runLessonRecords()).filter((l) => !isRetired(l));
    const snapshot = {
      failures: [
        ...learned.map((l) => ({ category: l.stage, summary: `${l.symptom}. Fix: ${l.fix}` })),
        ...memory.failures.map(({ category, pattern, fix }) => ({
          category,
          summary: fix ? `${pattern}. Fix: ${fix}` : pattern,
        })),
      ],
      patterns: Object.entries(memory.patterns?.project ?? {})
        .filter(([, value]) => value)
        .map(([key, value]) => ({ key, value })),
      decisions: memory.decisions.map((d) => ({ decision: d.type, rationale: d.summary })),
    };
    const { failures, patterns, decisions } = snapshot;
    return failures.length + patterns.length + decisions.length > 0 ? snapshot : null;
  }

  findFilePreviews(keywords: readonly string[]): readonly ContextFilePreview[] {
    const found: string[] = [];
    walkMatchingFiles(this.repoDir(), keywords, found, 3);
    return found.map((filePath) => ({
      basename: basename(filePath),
      lines: readFileSync(filePath, "utf8").split("\n").slice(0, 20),
    }));
  }

  readArchitectureDecisions(): string {
    const p = join(this.repoDir(), ".claude", "ARCHITECTURE.md");
    if (!existsSync(p)) return "# Architecture Decision Records\n\n(No ARCHITECTURE.md found)";
    const snippet = readFileSync(p, "utf8").split("\n").slice(0, 40).join("\n");
    return `# Architecture Decision Records\n\n${snippet}`;
  }

  writeBundle(markdown: string): string {
    const dest = this.bundlePath();
    mkdirSync(join(this.repoDir(), ".claude", "pipeline-artifacts"), { recursive: true });
    const tmp = `${dest}.${process.pid}.tmp`;
    writeFileSync(tmp, `${markdown}\n`, "utf8");
    renameSync(tmp, dest);
    return dest;
  }

  readBundle(): string | null {
    const p = this.bundlePath();
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  }

  clearBundle(): boolean {
    const p = this.bundlePath();
    if (!existsSync(p)) return false;
    rmSync(p, { force: true });
    return true;
  }

  async emitEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await withStateLease(this.durability, CONTEXT_EVENTS_RUN, async (fence) => {
      await this.durability.journal.append(fence, {
        at: this.nowIso(),
        type,
        data,
      });
      return ok(undefined);
    }).catch(() => {});
  }
}

export function buildContextEnginePort(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  cwd: () => string,
): FsContextEnginePort {
  return new FsContextEnginePort(new BunProcessRunner(), durability, env, cwd);
}
