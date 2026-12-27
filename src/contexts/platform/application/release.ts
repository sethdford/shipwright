/**
 * Port of `scripts/sw-release.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { parseVersion } from "../domain/release-semver";
import type { PlatformIO } from "./platform-io";
import { lastTag, nextRelease } from "./release-notes";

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
  "  help        Show this help message",
].join("\n");

async function handleStatus(ws: WorkspaceStore, io: PlatformIO): Promise<number> {
  const tag = await lastTag(ws);
  const range = tag ? `${tag}..HEAD` : "HEAD";
  const rev = await ws.run(["git", "rev-list", "--count", range], { timeoutMs: 5_000 });
  const branch = await ws.run(["git", "rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 5_000 });
  io.out(
    [
      "Release Status",
      `  Current version: ${tag ?? "none"}`,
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
  const { from, version, notes } = await nextRelease(ws);
  io.out(`Changelog generated from ${from} to ${version}:\n${notes}`);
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
  io.err(`Unknown command: ${sub}`);
  return 1;
}
