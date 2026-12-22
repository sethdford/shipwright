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
  "  report      Show documentation freshness summary",
  "  help        Show this help message",
].join("\n");

const CANDIDATE_DOCS = [
  "docs/reference/legacy-guide.md",
  "CLAUDE.md",
  "AGENTS.md",
  "README.md",
] as const;

/** The text that belongs in a section, or null when nothing generates a section of that name. */
async function generateSectionBody(
  ws: WorkspaceStore,
  root: string,
  id: string,
): Promise<string | null> {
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
  return null;
}

interface DocsState {
  checked: number;
  stale: number;
  readonly unknown: string[];
}

/** Counts the sections of one document into `state`, and answers with its text as it should be. */
async function refreshDoc(
  ws: WorkspaceStore,
  root: string,
  doc: { readonly name: string; readonly text: string },
  state: DocsState,
): Promise<string> {
  let updated = doc.text;
  for (const sec of extractAutoSections(doc.text)) {
    const expected = (await generateSectionBody(ws, root, sec.id))?.trim();
    if (expected === undefined) {
      state.unknown.push(`${doc.name}: ${sec.id}`);
      continue;
    }
    state.checked++;
    if (sec.current === expected) continue;
    state.stale++;
    updated = replaceAutoSection(updated, sec.id, expected);
  }
  return updated;
}

async function processDocs(ws: WorkspaceStore, root: string, write: boolean): Promise<DocsState> {
  const state: DocsState = { checked: 0, stale: 0, unknown: [] };
  for (const name of CANDIDATE_DOCS) {
    const text = await ws.readText(`${root}/${name}`);
    if (!text) continue;
    const updated = await refreshDoc(ws, root, { name, text }, state);
    if (write && updated !== text) await ws.writeText(`${root}/${name}`, updated);
  }
  return state;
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
  if (sub === "check" || sub === "sync" || sub === "report") {
    const res = await processDocs(ws, ws.cwd, sub === "sync");
    for (const section of res.unknown) {
      io.err(`Nothing generates the section ${section}, so it was left as it is.`);
    }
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
