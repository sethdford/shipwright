/**
 * Writes the "All commands" table on the website's CLI page from the command registry, so that a new
 * command shows up there without anyone remembering it. Run by `bun run docs:gen`.
 */
import { join, resolve } from "node:path";
import type { Command } from "../../src/cli/command";
import { commands } from "../../src/cli/commands";

const ROOT = resolve(import.meta.dir, "../..");
const TARGET_REL = "website/src/content/docs/reference/cli.mdx";
const START = "{/* BEGIN generated command table: bun run docs:gen */}";
const END = "{/* END generated command table */}";

/** MDX reads `<` and `{` as code, and a table reads `|` as a new cell. */
const escapeCell = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll("{", "&#123;")
    .replaceAll("|", "\\|")
    .replace(/\s+/g, " ")
    .trim();

export function renderCommandTable(cmds: readonly Pick<Command, "name" | "summary">[]): string {
  const rows = [...cmds]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => `| \`${c.name}\` | ${escapeCell(c.summary)} |`);
  return ["| Command | What it does |", "| --- | --- |", ...rows].join("\n");
}

/** The page with a fresh table, or undefined when the page has lost its markers. */
export function withCommandTable(page: string, table: string): string | undefined {
  const start = page.indexOf(START);
  const end = page.indexOf(END);
  if (start < 0 || end < start) return undefined;
  return `${page.slice(0, start + START.length)}\n\n${table}\n\n${page.slice(end)}`;
}

if (import.meta.main) {
  const file = Bun.file(join(ROOT, TARGET_REL));
  const current = await file.text();
  const next = withCommandTable(current, renderCommandTable(commands));
  if (next === undefined) {
    console.error(`${TARGET_REL} has lost the markers around its generated command table.`);
    process.exit(1);
  }
  if (Bun.argv.includes("--check")) {
    if (next !== current) {
      console.error(`${TARGET_REL} is stale. Run: bun run docs:gen`);
      process.exit(1);
    }
  } else {
    await Bun.write(file, next);
  }
}
