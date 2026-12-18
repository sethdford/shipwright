import type { WorkspaceStore } from "../../../shared/kernel/ports";

export interface PublicDashboardIO {
  out(line: string): void;
  err(line: string): void;
}

interface PublicDashConfig {
  privacy: string;
  domain: string;
  expiry_hours: number;
}

interface ShareLink {
  token: string;
  expires_at?: number;
}

const HELP_TEXT = [
  "shipwright public-dashboard — Shareable static status dashboards and embeds",
  "",
  "USAGE: shipwright public-dashboard <command> [args]",
  "",
  "COMMANDS:",
  "  export <file> [title]       Export a static HTML dashboard snapshot",
  "  embed <token> [format]      Generate iframe, markdown, or direct link embed",
  "  list                        List active share links",
  "  revoke <token>              Revoke a share link token",
  "  cleanup                     Remove expired share links",
  "  config [key] [value]        View or update public dashboard configuration",
  "  help                        Show this help message",
].join("\n");

async function loadConfig(ws: WorkspaceStore): Promise<PublicDashConfig> {
  const path = `${ws.home}/.shipwright/public-dashboard-config.json`;
  const raw = await ws.readText(path);
  const def: PublicDashConfig = { privacy: "public", domain: "localhost:8767", expiry_hours: 24 };
  if (!raw) {
    await ws.writeText(path, `${JSON.stringify(def, null, 2)}\n`);
    return def;
  }
  try {
    return { ...def, ...(JSON.parse(raw) as Partial<PublicDashConfig>) };
  } catch {
    return def;
  }
}

async function handleConfig(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PublicDashboardIO,
): Promise<number> {
  const cfg = await loadConfig(ws);
  const key = args[1];
  const val = args[2];
  if (!key) {
    io.out(JSON.stringify(cfg, null, 2));
    return 0;
  }
  const path = `${ws.home}/.shipwright/public-dashboard-config.json`;
  if (key === "privacy" && val) {
    cfg.privacy = val;
    await ws.writeText(path, `${JSON.stringify(cfg, null, 2)}\n`);
    io.out(`Privacy set to: ${val}`);
    return 0;
  }
  if (key === "domain" && val) {
    cfg.domain = val;
    await ws.writeText(path, `${JSON.stringify(cfg, null, 2)}\n`);
    io.out(`Custom domain set to: ${val}`);
    return 0;
  }
  if (key === "expiry" && val) {
    cfg.expiry_hours = Number.parseInt(val, 10) || 24;
    await ws.writeText(path, `${JSON.stringify(cfg, null, 2)}\n`);
    io.out(`Default expiry set to: ${cfg.expiry_hours}h`);
    return 0;
  }
  io.err(`Unknown config key: ${key}`);
  return 1;
}

function handleEmbed(
  args: readonly string[],
  cfg: PublicDashConfig,
  io: PublicDashboardIO,
): number {
  const token = (args[1] ?? "").trim();
  if (!token) {
    io.err("Token required.");
    return 1;
  }
  const format = args[2] ?? "link";
  const url = `https://${cfg.domain}/public-dashboard/${token}`;
  if (format === "iframe") {
    io.out(`<iframe src="${url}" width="100%" height="600" frameborder="0"></iframe>`);
    return 0;
  }
  if (format === "markdown") {
    io.out(`[![Pipeline Status](${url}/badge.svg)](${url})`);
    return 0;
  }
  io.out(url);
  return 0;
}

async function loadShareLinks(path: string, ws: WorkspaceStore): Promise<ShareLink[]> {
  const raw = await ws.readText(path);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ShareLink[]) : [];
  } catch {
    return [];
  }
}

async function handleLinks(
  cmd: string,
  token: string,
  ws: WorkspaceStore,
  io: PublicDashboardIO,
): Promise<number> {
  const path = `${ws.home}/.shipwright/public-dashboard-links.json`;
  const links = await loadShareLinks(path, ws);
  if (cmd === "list") {
    io.out("Active share links:");
    if (links.length === 0) io.out("  (none)");
    for (const l of links) io.out(`  ${l.token}`);
    return 0;
  }
  if (cmd === "cleanup") {
    const now = Math.floor(Date.now() / 1000);
    const active = links.filter((l) => !l.expires_at || l.expires_at > now);
    if (active.length === links.length) {
      io.out("No expired links found.");
      return 0;
    }
    await ws.writeText(path, `${JSON.stringify(active, null, 2)}\n`);
    io.out(`Removed ${links.length - active.length} expired link(s).`);
    return 0;
  }
  if (!token.trim()) {
    io.err("Token required.");
    return 1;
  }
  await ws.writeText(
    path,
    `${JSON.stringify(
      links.filter((l) => l.token !== token),
      null,
      2,
    )}\n`,
  );
  io.out(`Revoked token: ${token}`);
  return 0;
}

export async function runPublicDashboard(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PublicDashboardIO,
): Promise<number> {
  const cmd = args[0] ?? "help";
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (cmd === "config") return handleConfig(args, ws, io);
  if (cmd === "list" || cmd === "cleanup" || cmd === "revoke") {
    return handleLinks(cmd, args[1] ?? "", ws, io);
  }
  if (cmd === "embed") return handleEmbed(args, await loadConfig(ws), io);
  if (cmd === "export") {
    const outPath = args[1] ?? `${ws.home}/.shipwright/public-dashboard.html`;
    const title = args[2] ?? "Shipwright Status";
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1></body></html>\n`;
    await ws.writeText(outPath, html);
    io.out(`Exported public dashboard to ${outPath}`);
    return 0;
  }
  io.err(`Unknown command: ${cmd}`);
  return 1;
}
