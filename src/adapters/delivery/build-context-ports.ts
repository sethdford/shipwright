import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import type { ContextFilePreview, ContextMergedPr, ContextPorts } from "../../contexts/delivery";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { err, ok } from "../../shared/kernel/result";
import { runGhJson } from "../github/gh-json";
import { resolvePaths } from "../paths";
import { BunProcessRunner } from "../process/bun-process-runner";
import { runOrFail } from "../process/run-or-fail";

const MergedPrSchema = z.object({
  title: z.string(),
  additions: z.number().default(0),
  deletions: z.number().default(0),
  author: z.object({ login: z.string() }).nullable().optional(),
});

const IssueSchema = z.object({
  title: z.string().default(""),
  body: z.string().nullable().optional(),
});

const PREVIEW_EXTS = /\.(sh|md|ts|json)$/i;
const SKIP_DIRS = new Set([".git", "node_modules", ".claude"]);

function collectCandidateFiles(dir: string, out: string[]): void {
  let entries: { readonly name: string; isDirectory(): boolean; isFile(): boolean }[];
  try {
    entries = readdirSync(dir, { withFileTypes: true, encoding: "utf8" });
  } catch {
    return;
  }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) collectCandidateFiles(full, out);
    else if (e.isFile() && PREVIEW_EXTS.test(e.name)) {
      try {
        if (statSync(full).size <= 102_400) out.push(full);
      } catch {
        // skip vanished file
      }
    }
  }
}

function findPreviews(
  repoDir: string,
  keywords: readonly string[],
  limit: number,
): ContextFilePreview[] {
  if (keywords.length === 0) return [];
  const all: string[] = [];
  collectCandidateFiles(repoDir, all);
  const picked = new Set<string>();
  for (const kw of keywords) {
    const low = kw.toLowerCase();
    let perKw = 0;
    for (const file of all) {
      if (picked.size >= limit || perKw >= 2) break;
      if (file.toLowerCase().includes(low) && !picked.has(file)) {
        picked.add(file);
        perKw += 1;
      }
    }
    if (picked.size >= limit) break;
  }
  const previews: ContextFilePreview[] = [];
  for (const file of picked) {
    try {
      previews.push({
        name: basename(file),
        lines: readFileSync(file, "utf8").split(/\r?\n/).slice(0, 20),
      });
    } catch {
      // skip unreadable file
    }
  }
  return previews;
}

function buildContextFs(repoDir: string) {
  return {
    readText: (p: string): string | null => {
      try {
        return existsSync(p) ? readFileSync(p, "utf8") : null;
      } catch {
        return null;
      }
    },
    writeText: (p: string, content: string) => {
      try {
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, content, "utf8");
        return ok(undefined);
      } catch (cause) {
        return err({ kind: "failed" as const, message: `write ${p}: ${String(cause)}` });
      }
    },
    removeFile: (p: string): boolean => {
      if (!existsSync(p)) return false;
      unlinkSync(p);
      return true;
    },
    exists: (p: string) => existsSync(p),
    isDir: (p: string): boolean => {
      try {
        return statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
    join: (...parts: string[]) => join(...parts),
    findMatchingFiles: (kws: readonly string[], limit: number) => findPreviews(repoDir, kws, limit),
  };
}

function buildContextGit(runner: ProcessRunner, repoDir: string) {
  return {
    gitRemoteOrigin: async () => {
      const res = await runOrFail(runner, {
        argv: ["git", "config", "--get", "remote.origin.url"],
        cwd: repoDir,
        timeoutMs: 5_000,
      });
      return res.exitCode === 0 && res.stdout.trim() ? res.stdout.trim() : "local";
    },
    gitRecentCommits: async (limit: number) => {
      const res = await runOrFail(runner, {
        argv: ["git", "log", "--oneline", "--all", `--max-count=${limit}`],
        cwd: repoDir,
        timeoutMs: 5_000,
      });
      return res.exitCode === 0 && res.stdout.trim() ? res.stdout.trim() : "(no git history)";
    },
  };
}

function buildContextGh(runner: ProcessRunner) {
  return {
    fetchIssueSummary: async (issueNumber: string) => {
      const res = await runGhJson(
        runner,
        ["gh", "issue", "view", issueNumber, "--json", "title,body"],
        IssueSchema,
      );
      return res.ok ? `${res.value.title}: ${res.value.body ?? ""}` : null;
    },
    listMergedPrs: async (limit: number): Promise<readonly ContextMergedPr[] | null> => {
      const args = [
        "gh",
        "pr",
        "list",
        "--state",
        "merged",
        "--limit",
        String(limit),
        "--json",
        "title,mergedAt,additions,deletions,author",
      ];
      const res = await runGhJson(runner, args, z.array(MergedPrSchema));
      if (!res.ok) return null;
      return res.value.map((p) => ({
        title: p.title,
        authorLogin: p.author?.login ?? "unknown",
        additions: p.additions,
        deletions: p.deletions,
      }));
    },
  };
}

export function buildContextPorts(
  env: Readonly<Record<string, string | undefined>>,
  defaultRepoDir: string,
  version: string,
): ContextPorts {
  const paths = resolvePaths(env);
  const repoDir = env.SHIPWRIGHT_REPO_DIR || defaultRepoDir;
  const runner = new BunProcessRunner();
  return {
    repoDir,
    intelligenceCachePath:
      env.SHIPWRIGHT_INTELLIGENCE_CACHE || join(repoDir, ".claude", "intelligence-cache.json"),
    memoryRoot: join(paths.home, ".shipwright", "memory"),
    version,
    noGithub: env.NO_GITHUB === "true" || env.NO_GITHUB === "1",
    now: () => Date.now(),
    randomHex: () => randomBytes(16).toString("hex"),
    sha256Prefix12: (input) => createHash("sha256").update(input).digest("hex").slice(0, 12),
    ...buildContextFs(repoDir),
    ...buildContextGit(runner, repoDir),
    ...buildContextGh(runner),
  };
}
