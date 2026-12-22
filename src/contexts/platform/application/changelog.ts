/**
 * Port of `scripts/sw-changelog.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { type NextRelease, nextRelease } from "./release-notes";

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
  "  generate    Add the notes of the next release to CHANGELOG.md",
  "  preview     Show them only (--format markdown|json|github); this is the default",
  "  version     Recommend next semantic version bump from commits",
  "  migrate     Generate migration guide for breaking changes",
  "  formats     List the formats of preview",
  "  help        Show this help message",
].join("\n");

const FILE = "CHANGELOG.md";
const TITLE = "# Changelog\n";
const FORMATS: Readonly<Record<string, (next: NextRelease) => string>> = {
  markdown: (next) => next.notes,
  json: ({ from, version, bump, commits }) =>
    JSON.stringify({ from, version, bump, commits }, null, 2),
  // The heading of a GitHub release is its title.
  github: (next) => next.notes.split("\n").slice(2).join("\n"),
};

/** The newest release comes first. Writing the same notes again changes nothing. */
async function addToFile(next: NextRelease, ws: WorkspaceStore): Promise<string> {
  const path = `${ws.cwd}/${FILE}`;
  const old = (await ws.readText(path)) ?? "";
  if (old.includes(next.notes)) return `${FILE} has these notes already`;
  const rest = old.startsWith(TITLE) ? old.slice(TITLE.length).trimStart() : old;
  await ws.writeText(path, `${[TITLE, next.notes, rest].filter(Boolean).join("\n\n").trimEnd()}\n`);
  return `Added ${next.version} to ${FILE}`;
}

type Run = (next: NextRelease, args: readonly string[], ws: WorkspaceStore) => Promise<string>;

const COMMANDS: Readonly<Record<string, Run>> = {
  generate: (next, _args, ws) => addToFile(next, ws),
  preview: async (next, args) => {
    const format = args.includes("--format") ? args[args.indexOf("--format") + 1] : "markdown";
    const render = FORMATS[format ?? ""];
    if (!render) throw new Error(`Unknown format: ${format} (${Object.keys(FORMATS).join(", ")})`);
    return render(next);
  },
  version: async ({ from, bump, version }) =>
    `Current: ${from}\nRecommended bump: ${bump}\nNext version: ${version}`,
  migrate: async ({ commits }) => {
    const breaking = commits.filter((c) => c.breaking).map((c) => `- ${c.subject}`);
    if (breaking.length === 0) return "Migration guide: No breaking changes detected.";
    return `Migration guide (${breaking.length} breaking changes):\n${breaking.join("\n")}`;
  },
};

export async function runChangelog(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PlatformIO,
): Promise<number> {
  // `shipwright release changelog` comes here without a word more.
  const [sub = "preview", ...rest] = args;
  if (["help", "--help", "-h"].includes(sub)) {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "formats") {
    io.out(`Formats of preview: ${Object.keys(FORMATS).join(", ")}`);
    return 0;
  }
  const run = COMMANDS[sub];
  if (!run) {
    io.err(`Unknown command: ${sub}`);
    return 1;
  }
  try {
    io.out(await run(await nextRelease(ws), rest, ws));
    return 0;
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
}
