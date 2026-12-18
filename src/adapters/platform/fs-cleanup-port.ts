/** Filesystem, tmux, and git adapter for `shipwright cleanup` (F5). */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  type CleanupArtifactsInfo,
  type CleanupBranchesInfo,
  type CleanupCheckpointsInfo,
  type CleanupDirEntry,
  type CleanupHeartbeatEntry,
  type CleanupPort,
  type CleanupWindow,
  filterOrphanedBranches,
} from "../../contexts/platform";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { resolvePaths } from "../paths";

function countFilesRecursive(dir: string, suffix?: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) total += countFilesRecursive(full, suffix);
      else if (ent.isFile() && (!suffix || ent.name.endsWith(suffix))) total++;
    }
  } catch {
    return total;
  }
  return total;
}

function listImmediateSubdirs(dir: string, countSuffix?: string): CleanupDirEntry[] | null {
  if (!existsSync(dir)) return null;
  const out: CleanupDirEntry[] = [];
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const full = join(dir, ent.name);
      out.push({
        name: ent.name,
        path: full,
        count: countFilesRecursive(full, countSuffix),
      });
    }
  } catch {
    return out;
  }
  return out;
}

export class FsCleanupPort implements CleanupPort {
  private readonly home: string;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly cwd: () => string,
  ) {
    this.home = resolvePaths(env).home;
  }

  private async runCmd(argv: readonly string[]): Promise<{ ok: boolean; stdout: string }> {
    try {
      const res = await this.runner.run({
        argv: [...argv],
        cwd: this.cwd(),
        timeoutMs: 10_000,
      });
      return { ok: res.exitCode === 0 && !res.timedOut, stdout: res.stdout };
    } catch {
      return { ok: false, stdout: "" };
    }
  }

  private async projectRoot(): Promise<string> {
    const r = await this.runCmd(["git", "rev-parse", "--show-toplevel"]);
    const trimmed = r.stdout.trim();
    return r.ok && trimmed ? trimmed : this.cwd();
  }

  async listClaudeWindows(): Promise<readonly CleanupWindow[]> {
    const r = await this.runCmd([
      "tmux",
      "list-windows",
      "-a",
      "-F",
      "#{session_name}:#{window_index} #{window_name}",
    ]);
    if (!r.ok) return [];
    const out: CleanupWindow[] = [];
    for (const line of r.stdout.split("\n")) {
      const t = line.trim();
      if (!t || !/claude/i.test(t)) continue;
      const idx = t.indexOf(" ");
      if (idx <= 0) continue;
      out.push({ target: t.slice(0, idx), name: t.slice(idx + 1) });
    }
    return out;
  }

  async killWindow(target: string): Promise<boolean> {
    return (await this.runCmd(["tmux", "kill-window", "-t", target])).ok;
  }

  async listTeamDirs(): Promise<readonly CleanupDirEntry[] | null> {
    return listImmediateSubdirs(join(this.home, ".claude", "teams"));
  }

  async listTaskDirs(): Promise<readonly CleanupDirEntry[] | null> {
    return listImmediateSubdirs(join(this.home, ".claude", "tasks"), ".json");
  }

  async removeDir(dirPath: string): Promise<boolean> {
    try {
      rmSync(dirPath, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }

  async inspectArtifacts(): Promise<CleanupArtifactsInfo> {
    const dir = join(await this.projectRoot(), ".claude", "pipeline-artifacts");
    if (!existsSync(dir)) return { exists: false, fileCount: 0, sizeHuman: "0B" };
    const fileCount = countFilesRecursive(dir);
    let sizeHuman = "unknown";
    if (fileCount > 0) {
      const du = await this.runCmd(["du", "-sh", dir]);
      if (du.ok) sizeHuman = du.stdout.split(/\s+/)[0] || "unknown";
    }
    return { exists: true, fileCount, sizeHuman };
  }

  async clearArtifacts(): Promise<boolean> {
    const dir = join(await this.projectRoot(), ".claude", "pipeline-artifacts");
    try {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      return true;
    } catch {
      return false;
    }
  }

  async inspectCheckpoints(): Promise<CleanupCheckpointsInfo> {
    const dir = join(await this.projectRoot(), ".claude", "pipeline-artifacts", "checkpoints");
    if (!existsSync(dir)) return { exists: false, fileCount: 0 };
    try {
      const files = readdirSync(dir).filter((f) => f.endsWith("-checkpoint.json"));
      return { exists: true, fileCount: files.length };
    } catch {
      return { exists: true, fileCount: 0 };
    }
  }

  async removeCheckpoints(): Promise<boolean> {
    const dir = join(await this.projectRoot(), ".claude", "pipeline-artifacts", "checkpoints");
    if (!existsSync(dir)) return false;
    try {
      for (const f of readdirSync(dir)) {
        if (f.endsWith("-checkpoint.json")) unlinkSync(join(dir, f));
      }
      return true;
    } catch {
      return false;
    }
  }

  async readPipelineState(): Promise<string | null> {
    const p = join(await this.projectRoot(), ".claude", "pipeline-state.md");
    if (!existsSync(p)) return null;
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  }

  async removePipelineState(): Promise<boolean> {
    return this.removeFile(join(await this.projectRoot(), ".claude", "pipeline-state.md"));
  }

  async heartbeatStaleSeconds(): Promise<number> {
    const envVal = Number.parseInt(this.env.SW_HEARTBEAT_STALE_SECONDS ?? "", 10);
    return Number.isFinite(envVal) && envVal > 0 ? envVal : 3600;
  }

  async listStaleHeartbeats(
    staleThresholdSec: number,
  ): Promise<readonly CleanupHeartbeatEntry[] | null> {
    const dir = join(this.home, ".shipwright", "heartbeats");
    if (!existsSync(dir)) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    const out: CleanupHeartbeatEntry[] = [];
    try {
      for (const f of readdirSync(dir)) {
        if (!f.endsWith(".json")) continue;
        const full = join(dir, f);
        const st = statSync(full);
        if (!st.isFile()) continue;
        const age = nowSec - Math.floor(st.mtimeMs / 1000);
        if (age > staleThresholdSec) {
          out.push({ name: basename(f, ".json"), path: full, ageSeconds: age });
        }
      }
    } catch {
      return out;
    }
    return out;
  }

  async removeFile(filePath: string): Promise<boolean> {
    try {
      unlinkSync(filePath);
      return true;
    } catch {
      return false;
    }
  }

  async listOrphanedBranches(): Promise<CleanupBranchesInfo> {
    const inRepo = await this.runCmd(["git", "rev-parse", "--is-inside-work-tree"]);
    if (!inRepo.ok) return { inGitRepo: false, orphaned: [] };
    const wt = await this.runCmd(["git", "worktree", "list", "--porcelain"]);
    const worktrees = wt.stdout
      .split("\n")
      .filter((l) => l.startsWith("worktree "))
      .map((l) => l.slice("worktree ".length).trim());
    const br = await this.runCmd(["git", "branch", "--list", "pipeline/*", "--list", "daemon/*"]);
    return {
      inGitRepo: true,
      orphaned: filterOrphanedBranches(br.stdout.split("\n"), worktrees),
    };
  }

  async deleteBranch(branch: string): Promise<boolean> {
    return (await this.runCmd(["git", "branch", "-D", branch])).ok;
  }
}
