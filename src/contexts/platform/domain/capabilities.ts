/**
 * Normalized DDD Capability Catalog (F1 pure domain).
 * Maps all 11 Shipwright bounded contexts to single-purpose `<domain> <verb>`
 * capabilities, canonical CLI invocations, side-effect classes, and MCP tools.
 */

import {
  BOUNDED_CONTEXTS,
  type BoundedContext,
  CAPABILITY_ROWS,
  type SideEffectClass,
} from "./capabilities-data";

export { BOUNDED_CONTEXTS, type BoundedContext, type SideEffectClass };

export interface CapabilityEntry {
  readonly id: string;
  readonly domain: BoundedContext;
  readonly verb: string;
  readonly command: string;
  readonly subcommand?: string;
  readonly mcpTool?: string;
  readonly sideEffects: SideEffectClass;
  readonly jsonOutput: boolean;
  readonly summary: string;
}

export interface CapabilityFilter {
  readonly domain?: BoundedContext;
  readonly mcpOnly?: boolean;
  readonly sideEffects?: SideEffectClass;
}

export const CAPABILITY_CATALOG: readonly CapabilityEntry[] = CAPABILITY_ROWS.map(
  ([domain, verb, command, sideEffects, summary, subcommand, mcpTool]) => ({
    id: `${domain}.${verb}`,
    domain,
    verb,
    command,
    ...(subcommand ? { subcommand } : {}),
    ...(mcpTool ? { mcpTool } : {}),
    sideEffects,
    jsonOutput: true,
    summary,
  }),
);

export function isBoundedContext(value: string): value is BoundedContext {
  return (BOUNDED_CONTEXTS as readonly string[]).includes(value);
}

export function listCapabilities(filter?: CapabilityFilter): readonly CapabilityEntry[] {
  return CAPABILITY_CATALOG.filter((entry) => {
    if (filter?.domain && entry.domain !== filter.domain) return false;
    if (filter?.mcpOnly && !entry.mcpTool) return false;
    if (filter?.sideEffects && entry.sideEffects !== filter.sideEffects) return false;
    return true;
  });
}

export function resolveDomainVerb(domain: string, verb: string): CapabilityEntry | null {
  const normDomain = domain.trim().toLowerCase();
  const normVerb = verb.trim().toLowerCase();
  return CAPABILITY_CATALOG.find((c) => c.domain === normDomain && c.verb === normVerb) ?? null;
}

const escapeCell = (value: string): string => value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export function renderCapabilitiesMarkdown(entries: readonly CapabilityEntry[]): string {
  const header = "| Domain | Verb | CLI Command | MCP Tool | Side Effects | Summary |";
  const separator = "| --- | --- | --- | --- | --- | --- |";
  const rows = entries.map((c) => {
    const cli = c.subcommand ? `${c.command} ${c.subcommand}` : c.command;
    const mcp = c.mcpTool ? `\`${escapeCell(c.mcpTool)}\`` : "—";
    return `| ${escapeCell(c.domain)} | ${escapeCell(c.verb)} | \`sw ${escapeCell(cli)}\` | ${mcp} | ${escapeCell(c.sideEffects)} | ${escapeCell(c.summary)} |`;
  });
  return [header, separator, ...rows].join("\n");
}

export function renderCapabilitiesText(entries: readonly CapabilityEntry[]): string {
  const lines: string[] = [];
  let currentDomain = "";
  for (const c of entries) {
    if (c.domain !== currentDomain) {
      if (lines.length > 0) lines.push("");
      lines.push(`[${c.domain}]`);
      currentDomain = c.domain;
    }
    const cli = c.subcommand ? `${c.command} ${c.subcommand}` : c.command;
    const mcp = c.mcpTool ? `  mcp:${c.mcpTool}` : "";
    lines.push(
      `  ${c.verb.padEnd(18)} -> sw ${cli.padEnd(22)} (${c.sideEffects})${mcp} — ${c.summary}`,
    );
  }
  return lines.join("\n");
}
