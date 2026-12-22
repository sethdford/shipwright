import { byCodeUnit } from "../../../shared/kernel/order";

/**
 * Pure AUTO-marker documentation section parser and renderer (F1).
 */

export interface AutoSection {
  readonly id: string;
  readonly current: string;
}

export interface ScriptMeta {
  readonly name: string;
  readonly lines: number;
  readonly purpose: string;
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

export function extractScriptPurpose(name: string, content: string): string {
  if (name === "sw") return "CLI router";
  for (const line of content.split("\n").slice(0, 12)) {
    const clean = line
      .replace(/^#\s*/, "")
      .replace(/[║╔╗╚╝═]/g, "")
      .trim();
    const dash = clean.search(/[—-]/);
    const purpose =
      dash < 0
        ? ""
        : clean
            .slice(dash)
            .replace(/^(?:—|--|-)/, "")
            .trim();
    if (purpose) return purpose;
  }
  return "Shipwright CLI module";
}

export function renderScriptsTable(entries: readonly ScriptMeta[]): string {
  const rows = [...entries]
    .filter(
      (e) =>
        e.name === "sw" ||
        (e.name.startsWith("sw-") &&
          e.name.endsWith(".sh") &&
          !e.name.endsWith("-test.sh") &&
          !e.name.startsWith("sw-github-")),
    )
    .sort((a, b) => {
      if (a.name === "sw") return -1;
      if (b.name === "sw") return 1;
      return a.name.localeCompare(b.name);
    })
    .map((e) => `| \`scripts/${e.name}\` | ${e.lines} | ${e.purpose} |`);
  return ["| File | Lines | Purpose |", "| --- | ---: | --- |", ...rows].join("\n");
}

export function renderTestSuitesTable(scripts: readonly string[]): string {
  const rows = scripts
    .filter((f) => f.endsWith("-test.sh"))
    .sort(byCodeUnit)
    .map((f) => `| \`scripts/${f}\` | Automated test suite |`);
  return ["| Test Suite | Coverage |", "| --- | --- |", ...rows].join("\n");
}

export function renderFeatureFlagsTable(policyJson: string | null): string {
  const rows: string[] = [];
  if (policyJson) {
    try {
      const parsed = JSON.parse(policyJson) as Record<string, unknown>;
      const intel = (parsed.intelligence ?? parsed) as Record<string, unknown>;
      for (const [k, v] of Object.entries(intel)) {
        if (typeof v === "boolean" || typeof v === "string" || typeof v === "number") {
          rows.push(
            `| \`intelligence.${k}\` | \`${String(v)}\` | Configured via policy/daemon config |`,
          );
        }
      }
    } catch {
      /* ignore invalid json */
    }
  }
  if (rows.length === 0) {
    rows.push("| `intelligence.enabled` | `true` | Enable intelligence features |");
    rows.push("| `intelligence.cache_ttl_seconds` | `300` | Analysis cache TTL |");
    rows.push("| `intelligence.anomaly_threshold` | `2.0` | Anomaly z-score threshold |");
  }
  return ["| Flag | Default | Purpose |", "| --- | --- | --- |", ...rows].join("\n");
}
