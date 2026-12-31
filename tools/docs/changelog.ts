/**
 * What changed since the last release, one small file for each change (`changelog.d/fixed-short-name.md`).
 * GitHub calls two changes that add a line at the same place of one file a conflict, whatever `.gitattributes`
 * says, and a run that meets one merges, waits for all checks again and repeats its review (ADR-0092).
 *
 *   bun run changelog 21.0.0           write the release into CHANGELOG.md and delete the files
 *   bun tools/docs/changelog.ts --check   the files are well formed, and nobody wrote in CHANGELOG.md
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const GROUPS = ["Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"] as const;
const NAME = /^(added|changed|deprecated|removed|fixed|security)-[a-z0-9][a-z0-9-]*\.md$/;
const HEADING = "## [Unreleased]";
export const POINTER =
  "Each change since the last release has a file in [`changelog.d/`](changelog.d/README.md).";

export interface Piece {
  readonly name: string;
  readonly text: string;
}

export function pieceProblems({ name, text }: Piece): readonly string[] {
  if (!NAME.test(name))
    return [
      `changelog.d/${name}: call it <group>-<short-name>.md, with a group of ${GROUPS.join(", ").toLowerCase()}`,
    ];
  const lines = text.trimEnd().split("\n");
  // A line of its own that is no entry would end up as loose text between the entries of others.
  return lines.every((l) => /^(- |\s{2,})\S/.test(l)) && lines[0]?.startsWith("- ")
    ? []
    : [`changelog.d/${name}: write each entry as a line that starts with "- "`];
}

/** The part of the changelog between the unreleased heading and the last release. */
function unreleased(changelog: string) {
  const start = changelog.indexOf(HEADING) + HEADING.length;
  const end = changelog.indexOf("\n---\n", start);
  if (start < HEADING.length || end < 0) throw new Error(`CHANGELOG.md has no ${HEADING} section`);
  return { start, end, text: changelog.slice(start, end).trim() };
}

export const strayEntries = (changelog: string): readonly string[] =>
  unreleased(changelog).text === POINTER
    ? []
    : [
        `CHANGELOG.md: "${HEADING}" holds only the pointer to changelog.d/. Move your entry to a file there`,
      ];

/** The changelog with a section for the release, from all pieces in the order of their groups. */
export function release(
  changelog: string,
  pieces: readonly Piece[],
  version: string,
  date: string,
) {
  const { end } = unreleased(changelog);
  const groups = GROUPS.flatMap((group) => {
    const mine = pieces.filter((p) => p.name.startsWith(`${group.toLowerCase()}-`));
    return mine.length > 0 ? [`### ${group}\n${mine.map((p) => p.text.trimEnd()).join("\n")}`] : [];
  });
  const section = `\n---\n\n## [${version}] — ${date}\n\n${groups.join("\n\n")}\n`;
  return `${changelog.slice(0, end)}${section}${changelog.slice(end)}`;
}

function readPieces(dir: string): readonly Piece[] {
  return readdirSync(dir)
    .filter((name) => name !== "README.md")
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
}

function main(arg: string): readonly string[] {
  const root = resolve(import.meta.dir, "../..");
  const dir = join(root, "changelog.d");
  const file = join(root, "CHANGELOG.md");
  const changelog = readFileSync(file, "utf8");
  const pieces = readPieces(dir);
  const problems = [...pieces.flatMap(pieceProblems), ...strayEntries(changelog)];
  if (arg === "--check" || problems.length > 0) return problems;
  if (!/^\d+\.\d+\.\d+$/.test(arg)) return ["Name the version, such as: bun run changelog 21.0.0"];
  if (pieces.length === 0) return ["changelog.d/ holds no change to release"];
  writeFileSync(file, release(changelog, pieces, arg, new Date().toISOString().slice(0, 10)));
  for (const { name } of pieces) rmSync(join(dir, name));
  return [];
}

if (import.meta.main) {
  const problems = main(Bun.argv[2] ?? "");
  for (const p of problems) console.error(`CHANGELOG ${p}`);
  if (problems.length > 0) process.exit(1);
  console.log("changelog ok");
}
