/**
 * Port of `scripts/sw-changelog.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  bumpVersion,
  parseGitLogLines,
  recommendBump,
  renderChangelogMarkdown,
} from "../domain/release-semver";

export interface PlatformIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "Shipwright Changelog — Release notes & semantic version recommender",
  "",
  "USAGE",
  "  shipwright changelog <command> [options]",
  "",
  "COMMANDS",
  "  generate    Generate release notes from conventional commits",
  "  preview     Preview release notes without writing CHANGELOG.md",
  "  version     Recommend next semantic version bump from commits",
  "  migrate     Generate migration guide for breaking changes",
  "  formats     List supported output formats (markdown, json, github)",
  "  help        Show this help message",
].join("\n");

async function readTagAndCommits(ws: WorkspaceStore) {
  const tagRes = await ws.run(["git", "describe", "--tags", "--abbrev=0"], { timeoutMs: 5_000 });
  const fromTag = tagRes.exitCode === 0 && tagRes.stdout.trim() ? tagRes.stdout.trim() : "v0.0.0";
  const logRes = await ws.run(
    ["git", "log", "--pretty=format:%h|%an|%ae|%ad|%s|%b", "--date=short"],
    {
      timeoutMs: 10_000,
    },
  );
  const commits = parseGitLogLines(logRes.stdout);
  return { fromTag, commits };
}

export async function runChangelog(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PlatformIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "formats") {
    io.out(
      "Supported changelog formats:\n  markdown  Keep a Changelog Markdown\n  json      Structured JSON\n  github    GitHub Release body",
    );
    return 0;
  }
  if (sub === "generate" || sub === "preview") {
    const { fromTag, commits } = await readTagAndCommits(ws);
    const bump = recommendBump(commits);
    const nextVer = bumpVersion(fromTag, bump) ?? "v0.1.0";
    io.out(renderChangelogMarkdown(fromTag, nextVer, commits));
    return 0;
  }
  if (sub === "version") {
    const { fromTag, commits } = await readTagAndCommits(ws);
    const bump = recommendBump(commits);
    const nextVer = bumpVersion(fromTag, bump) ?? "v0.1.0";
    io.out(`Current: ${fromTag}\nRecommended bump: ${bump}\nNext version: ${nextVer}`);
    return 0;
  }
  if (sub === "migrate") {
    const { commits } = await readTagAndCommits(ws);
    const breaking = commits.filter((c) => c.breaking);
    io.out(
      breaking.length === 0
        ? "Migration guide: No breaking changes detected."
        : `Migration guide (${breaking.length} breaking changes):\n${breaking.map((b) => `- ${b.subject}`).join("\n")}`,
    );
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}
