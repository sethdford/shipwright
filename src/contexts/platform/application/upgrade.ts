/**
 * Port of `scripts/sw-upgrade.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { PlatformIO } from "./changelog";

const MANAGED_FILES: ReadonlyArray<{ src: string; destRel: string; protected?: boolean }> = [
  { src: "scripts/sw-doctor.sh", destRel: ".local/bin/sw-doctor.sh" },
  { src: "scripts/sw-status.sh", destRel: ".local/bin/sw-status.sh" },
  { src: "scripts/sw-loop.sh", destRel: ".local/bin/sw-loop.sh" },
  { src: "tmux/tmux.conf", destRel: ".tmux/tmux.conf", protected: true },
];

const HELP_TEXT = [
  "Shipwright Upgrade — Detect and apply updates from a Shipwright checkout",
  "",
  "USAGE",
  "  shipwright upgrade [--repo-path <dir>] [--apply]",
].join("\n");

function parseUpgradeArgs(
  args: readonly string[],
  envRepo?: string,
): { repoPath: string; apply: boolean; help: boolean } {
  let repoPath = envRepo || "";
  let apply = false;
  let help = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--help" || a === "-h" || a === "help") help = true;
    else if (a === "--apply") apply = true;
    else if (a === "--repo-path" && args[i + 1]) repoPath = args[++i] ?? "";
  }
  return { repoPath, apply, help };
}

function simpleHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

async function resolveRepoPath(ws: WorkspaceStore, explicit: string): Promise<string> {
  if (explicit) return explicit;
  const r = await ws.run(["git", "rev-parse", "--show-toplevel"], { timeoutMs: 3_000 });
  return r.exitCode === 0 && r.stdout.trim() ? r.stdout.trim() : ws.cwd;
}

async function syncManagedFiles(
  ws: WorkspaceStore,
  repoPath: string,
  apply: boolean,
): Promise<{
  upToDate: number;
  missing: number;
  modified: number;
  entries: Record<string, string>;
}> {
  let upToDate = 0;
  let missing = 0;
  let modified = 0;
  const entries: Record<string, string> = {};
  for (const item of MANAGED_FILES) {
    const srcText = await ws.readText(`${repoPath}/${item.src}`);
    if (srcText === null) continue;
    const srcHash = simpleHash(srcText);
    entries[item.src] = srcHash;
    const destPath = `${ws.home}/${item.destRel}`;
    const destText = await ws.readText(destPath);
    if (destText === null) {
      missing++;
      if (apply) await ws.writeText(destPath, srcText);
    } else if (simpleHash(destText) === srcHash) {
      upToDate++;
    } else {
      modified++;
      if (apply) {
        await ws.writeText(`${destPath}.pre-upgrade.bak`, destText);
        await ws.writeText(destPath, srcText);
      }
    }
  }
  return { upToDate, missing, modified, entries };
}

export async function runUpgrade(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PlatformIO,
): Promise<number> {
  const opts = parseUpgradeArgs(args, ws.env.SHIPWRIGHT_REPO_PATH);
  if (opts.help) {
    io.out(HELP_TEXT);
    return 0;
  }
  const repoPath = await resolveRepoPath(ws, opts.repoPath);
  io.out(`Comparing installed Shipwright files against ${repoPath}`);
  const { upToDate, missing, modified, entries } = await syncManagedFiles(ws, repoPath, opts.apply);
  const manifest = { schema: 1, repo_path: repoPath, files: entries };
  await ws.writeText(
    `${ws.home}/.shipwright/manifest.json`,
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  if (opts.apply) {
    io.out(`Applying updates from ${repoPath}...`);
    io.out(`Manifest updated (${upToDate} UP TO DATE, ${modified} updated, ${missing} installed).`);
    return 0;
  }
  io.out(`SUMMARY: ${upToDate} UP TO DATE, ${modified} modified, ${missing} MISSING`);
  if (modified > 0 || missing > 0) io.out("Run with --apply to install or update changed files.");
  return 0;
}
