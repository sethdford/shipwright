/** Thin CLI command for `shipwright capabilities` — self-describing DDD capability catalog. */
import {
  BOUNDED_CONTEXTS,
  isBoundedContext,
  listCapabilities,
  renderCapabilitiesText,
  resolveDomainVerb,
  type SideEffectClass,
} from "../../contexts/platform";
import type { Command } from "../command";

const VALID_EFFECTS: readonly SideEffectClass[] = ["read-only", "local-write", "external-fenced"];

function parseFlags(args: readonly string[]): {
  json: boolean;
  mcpOnly: boolean;
  domain?: string;
  sideEffects?: string;
  help: boolean;
  positionals: string[];
} {
  let json = false;
  let mcpOnly = false;
  let help = false;
  let domain: string | undefined;
  let sideEffects: string | undefined;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--json") json = true;
    else if (a === "--mcp") mcpOnly = true;
    else if (a === "--help" || a === "-h" || a === "help") help = true;
    else if (a === "--domain" && args[i + 1]) domain = args[++i];
    else if (a === "--side-effects" && args[i + 1]) sideEffects = args[++i];
    else positionals.push(a);
  }
  return { json, mcpOnly, domain, sideEffects, help, positionals };
}

function resolveCapability(
  pos: readonly string[],
  json: boolean,
  io: { out(s: string): void; err(s: string): void },
): number {
  const dom = pos[1] ?? "";
  const verb = pos[2] ?? "";
  const entry = resolveDomainVerb(dom, verb);
  if (!entry) {
    io.err(`Unknown capability: ${dom}.${verb}\n`);
    return 1;
  }
  io.out(json ? `${JSON.stringify(entry, null, 2)}\n` : `${renderCapabilitiesText([entry])}\n`);
  return 0;
}

export const capabilitiesCommand: Command = {
  name: "capabilities",
  aliases: ["caps"],
  summary: "List normalized DDD capabilities, side-effect classes, and MCP tools",
  usage:
    "shipwright capabilities [--domain <context>] [--mcp] [--side-effects <class>] [--json]\n  shipwright capabilities resolve <domain> <verb> [--json]",
  subcommands: ["resolve"],
  async run(args, ctx) {
    const f = parseFlags(args);
    if (f.help) {
      ctx.io.out(`${this.usage}\n\nDomains: ${BOUNDED_CONTEXTS.join(", ")}\n`);
      return 0;
    }
    if (f.positionals[0] === "resolve") return resolveCapability(f.positionals, f.json, ctx.io);
    let domain: (typeof BOUNDED_CONTEXTS)[number] | undefined;
    if (f.domain) {
      if (!isBoundedContext(f.domain)) {
        ctx.io.err(`Unknown domain '${f.domain}'. Valid: ${BOUNDED_CONTEXTS.join(", ")}\n`);
        return 2;
      }
      domain = f.domain;
    }
    if (f.sideEffects && !VALID_EFFECTS.includes(f.sideEffects as SideEffectClass)) {
      ctx.io.err(`Unknown side-effects '${f.sideEffects}'. Valid: ${VALID_EFFECTS.join(", ")}\n`);
      return 2;
    }
    const entries = listCapabilities({
      ...(domain ? { domain } : {}),
      ...(f.mcpOnly ? { mcpOnly: true } : {}),
      ...(f.sideEffects ? { sideEffects: f.sideEffects as SideEffectClass } : {}),
    });
    const out = f.json
      ? JSON.stringify(
          { schema: 1, domains: BOUNDED_CONTEXTS, count: entries.length, capabilities: entries },
          null,
          2,
        )
      : renderCapabilitiesText(entries);
    ctx.io.out(`${out}\n`);
    return 0;
  },
};
