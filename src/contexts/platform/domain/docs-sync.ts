/**
 * Pure AUTO-marker documentation section parser and renderer (F1).
 */

export interface AutoSection {
  readonly id: string;
  readonly current: string;
}

export function extractAutoSections(markdown: string): AutoSection[] {
  const sections: AutoSection[] = [];
  const re = /<!--\s*AUTO:([a-zA-Z0-9_-]+)\s*-->\n?([\s\S]*?)<!--\s*\/AUTO:\1\s*-->/g;
  for (const m of markdown.matchAll(re)) {
    sections.push({ id: m[1] ?? "", current: (m[2] ?? "").trim() });
  }
  return sections;
}

export function replaceAutoSection(markdown: string, id: string, body: string): string {
  const start = `<!-- AUTO:${id} -->`;
  const end = `<!-- /AUTO:${id} -->`;
  const re = new RegExp(`${start}[\\s\\S]*?${end}`, "g");
  return markdown.replace(re, `${start}\n${body.trim()}\n${end}`);
}

export function renderScriptsTable(scripts: readonly string[]): string {
  const rows = scripts
    .filter(
      (f) => f === "sw" || (f.startsWith("sw-") && f.endsWith(".sh") && !f.endsWith("-test.sh")),
    )
    .sort()
    .map((f) => `| \`scripts/${f}\` | Shipwright CLI module |`);
  return ["| Script | Purpose |", "| --- | --- |", ...rows].join("\n");
}

export function renderTestSuitesTable(scripts: readonly string[]): string {
  const rows = scripts
    .filter((f) => f.endsWith("-test.sh"))
    .sort()
    .map((f) => `| \`scripts/${f}\` | Automated test suite |`);
  return ["| Test Suite | Coverage |", "| --- | --- |", ...rows].join("\n");
}

export function renderFeatureFlagsTable(policyJson: string | null): string {
  let flags: Array<[string, string]> = [];
  if (policyJson) {
    try {
      const parsed = JSON.parse(policyJson) as Record<string, unknown>;
      const intel = (parsed.intelligence ?? parsed) as Record<string, unknown>;
      flags = Object.entries(intel)
        .filter(([, v]) => typeof v === "boolean" || typeof v === "string" || typeof v === "number")
        .map(([k, v]) => [k, String(v)]);
    } catch {
      /* ignore invalid json */
    }
  }
  const rows =
    flags.length > 0
      ? flags.map(([k, v]) => `| \`${k}\` | \`${v}\` |`)
      : ["| `(default)` | `enabled` |"];
  return ["| Flag | Default |", "| --- | --- |", ...rows].join("\n");
}
