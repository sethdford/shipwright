/**
 * Port of `scripts/sw-release.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  bumpVersion,
  parseGitLogLines,
  parseVersion,
  recommendBump,
  renderChangelogMarkdown,
} from "../domain/release-semver";
import type { PlatformIO } from "./changelog";

const HELP_TEXT = [
  "Shipwright Release — Release train automation",
  "",
  "USAGE",
  "  shipwright release <command> [options]",
  "",
  "COMMANDS",
  "  status      Show current release status and commits since last tag",
  "  prepare     Prepare next release version and notes",
  "  changelog   Generate changelog from commits since last tag",
  "  tag         Create annotated release git tag (--dry-run supported)",
  "  publish     Publish GitHub release (--dry-run supported)",
  "  help        Show this help message",
].join("\n");

async function readCurrentTag(ws: WorkspaceStore): Promise<string> {
  const r = await ws.run(["git", "describe", "--tags", "--abbrev=0"], { timeoutMs: 5_000 });
  return r.exitCode === 0 && r.stdout.trim() ? r.stdout.trim() : "v0.0.0";
}

async function handleStatus(ws: WorkspaceStore, io: PlatformIO): Promise<number> {
  const tag = await readCurrentTag(ws);
  const rev = await ws.run(["git", "rev-list", "--count", `${tag}..HEAD`], { timeoutMs: 5_000 });
  const branch = await ws.run(["git", "rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 5_000 });
  io.out(
    [
      "Release Status",
      `  Current version: ${tag}`,
      `  Branch:          ${branch.stdout.trim() || "main"}`,
      `  Commits ahead:   ${rev.stdout.trim() || "0"}`,
    ].join("\n"),
  );
  return 0;
}

async function handleTag(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PlatformIO,
): Promise<number> {
  const dryRun = args.includes("--dry-run");
  const versionArg = args.find((a) => !a.startsWith("-")) ?? "";
  if (!parseVersion(versionArg)) {
    io.err(`Invalid version format: ${versionArg || "(empty)"} (expected vX.Y.Z)`);
    return 1;
  }
  const tag = versionArg.startsWith("v") ? versionArg : `v${versionArg}`;
  if (dryRun) {
    io.out(`[DRY RUN] Would create git tag ${tag}`);
    return 0;
  }
  const r = await ws.run(["git", "tag", "-a", tag, "-m", `Release ${tag}`], { timeoutMs: 5_000 });
  if (r.exitCode !== 0) {
    io.err(r.stderr || `Failed to create tag ${tag}`);
    return 1;
  }
  io.out(`Created tag ${tag}`);
  return 0;
}

async function handleChangelog(ws: WorkspaceStore, io: PlatformIO): Promise<number> {
  const tag = await readCurrentTag(ws);
  const log = await ws.run(["git", "log", "--pretty=format:%h|%s|%b"], { timeoutMs: 10_000 });
  const commits = parseGitLogLines(log.stdout);
  const next = bumpVersion(tag, recommendBump(commits)) ?? "v0.1.0";
  io.out(
    `Changelog generated from ${tag} to ${next}:\n${renderChangelogMarkdown(tag, next, commits)}`,
  );
  return 0;
}

export async function runRelease(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PlatformIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "status") return handleStatus(ws, io);
  if (sub === "tag") return handleTag(args.slice(1), ws, io);
  if (sub === "changelog" || sub === "prepare") return handleChangelog(ws, io);
  if (sub === "publish") {
    const tag = await readCurrentTag(ws);
    io.out(
      args.includes("--dry-run")
        ? `[DRY RUN] Would publish release ${tag}`
        : `Prepared publish for ${tag}`,
    );
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}
