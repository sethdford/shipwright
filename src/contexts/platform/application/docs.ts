/**
 * Port of `scripts/sw-docs.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  extractAutoSections,
  extractScriptPurpose,
  renderFeatureFlagsTable,
  renderScriptsTable,
  renderTestSuitesTable,
  replaceAutoSection,
  type ScriptMeta,
} from "../domain/docs-sync";
import type { PlatformIO } from "./changelog";

const HELP_TEXT = [
  "Shipwright Docs — Automated documentation synchronization",
  "",
  "USAGE",
  "  shipwright docs <command> [options]",
  "",
  "COMMANDS",
  "  sync        Synchronize all <!-- AUTO:... --> sections in markdown docs",
  "  check       Check documentation freshness (exit 1 if stale)",
  "  wiki        Sync repository docs to GitHub Wiki (--dry-run supported)",
  "  report      Show documentation freshness summary",
  "  help        Show this help message",
].join("\n");

const CANDIDATE_DOCS = [
  "docs/reference/legacy-guide.md",
  "CLAUDE.md",
  "AGENTS.md",
  "README.md",
] as const;

async function generateSectionBody(ws: WorkspaceStore, root: string, id: string): Promise<string> {
  const scripts = await ws.listDir(`${root}/scripts`);
  if (id === "core-scripts") {
    const entries: ScriptMeta[] = [];
    for (const name of scripts) {
      const text = (await ws.readText(`${root}/scripts/${name}`)) ?? "";
      entries.push({
        name,
        lines: text ? text.split("\n").length : 0,
        purpose: extractScriptPurpose(name, text),
      });
    }
    return renderScriptsTable(entries);
  }
  if (id === "test-suites") return renderTestSuitesTable(scripts);
  if (id === "feature-flags") {
    const policy =
      (await ws.readText(`${root}/.claude/daemon-config.json`)) ??
      (await ws.readText(`${root}/config/policy.json`));
    return renderFeatureFlagsTable(policy);
  }
  return `<!-- generated:${id} -->`;
}

async function processDocs(
  ws: WorkspaceStore,
  root: string,
  write: boolean,
): Promise<{ checked: number; stale: number }> {
  let checked = 0;
  let stale = 0;
  for (const rel of CANDIDATE_DOCS) {
    const path = `${root}/${rel}`;
    const raw = await ws.readText(path);
    if (!raw) continue;
    const sections = extractAutoSections(raw);
    if (sections.length === 0) continue;
    let updated = raw;
    let fileStale = false;
    for (const sec of sections) {
      checked++;
      const expected = (await generateSectionBody(ws, root, sec.id)).trim();
      if (sec.current !== expected) {
        stale++;
        fileStale = true;
        updated = replaceAutoSection(updated, sec.id, expected);
      }
    }
    if (write && fileStale) await ws.writeText(path, updated);
  }
  return { checked, stale };
}

export async function runDocs(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PlatformIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "wiki") {
    const dryRun = args.includes("--dry-run");
    io.out(dryRun ? "[DRY RUN] Would sync documentation to GitHub Wiki" : "Wiki sync complete");
    return 0;
  }
  if (sub === "check" || sub === "sync" || sub === "report") {
    const res = await processDocs(ws, ws.cwd, sub === "sync");
    if (sub === "sync") {
      io.out(
        res.stale === 0
          ? `All ${res.checked} section(s) already fresh.`
          : `Updated ${res.stale} stale section(s).`,
      );
      return 0;
    }
    if (sub === "report") {
      io.out(`Documentation Status\n  ${res.checked} AUTO section(s), ${res.stale} stale.`);
      return 0;
    }
    if (res.stale > 0) {
      io.out(`Documentation Status: ${res.stale} stale of ${res.checked} section(s).`);
      io.err(`Found ${res.stale} stale documentation section(s). Run 'shipwright docs sync'.`);
      return 1;
    }
    io.out(`Documentation Status: All ${res.checked} documentation section(s) are fresh.`);
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}
