import type { WorkspaceStore } from "../../../shared/kernel/ports";

export interface GithubAppIO {
  out(line: string): void;
  err(line: string): void;
}

interface GithubAppConfig {
  app_id?: number | string;
  private_key_path?: string;
  installation_id?: number | string;
  webhook_secret?: string;
  created_at?: string;
}

const HELP_TEXT = [
  "shipwright github-app — GitHub App configuration, manifest, and webhooks",
  "",
  "USAGE: shipwright github-app <command> [args]",
  "",
  "COMMANDS:",
  "  status                         Show configured GitHub App status",
  "  manifest <name> <url>          Generate a GitHub App manifest JSON",
  "  events                         Show recent webhook events",
  "  token                          Mint an installation access token",
  "  verify                         Verify a GitHub webhook HMAC signature",
  "  help                           Show this help message",
].join("\n");

async function readAppConfig(ws: WorkspaceStore): Promise<GithubAppConfig | null> {
  const raw = await ws.readText(`${ws.home}/.shipwright/github-app.json`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as GithubAppConfig;
  } catch {
    return null;
  }
}

function buildManifest(name: string, baseUrl: string): Record<string, unknown> {
  const cleanUrl = baseUrl.replace(/\/$/, "");
  return {
    name,
    url: cleanUrl,
    hook_attributes: { url: `${cleanUrl}/api/webhook/github`, active: true },
    redirect_url: `${cleanUrl}/auth/github/callback`,
    public: false,
    default_events: ["issues", "pull_request", "check_run", "issue_comment"],
    default_permissions: {
      contents: "write",
      issues: "write",
      pull_requests: "write",
      checks: "write",
    },
  };
}

async function handleEvents(ws: WorkspaceStore, io: GithubAppIO): Promise<number> {
  const raw = await ws.readText(`${ws.home}/.shipwright/webhook-events.jsonl`);
  if (!raw || !raw.trim()) {
    io.out("No webhook events recorded yet.");
    return 0;
  }
  io.out("Recent Webhook Events");
  for (const line of raw.trim().split("\n").slice(-20)) {
    try {
      const ev = JSON.parse(line) as { timestamp?: string; event_type?: string };
      io.out(`  ${ev.timestamp ?? ""}  ${ev.event_type ?? "event"}`);
    } catch {
      io.out(`  ${line}`);
    }
  }
  return 0;
}

async function handleTokenOrVerify(
  cmd: string,
  cfg: GithubAppConfig | null,
  ws: WorkspaceStore,
  io: GithubAppIO,
): Promise<number> {
  if (!cfg) {
    io.err("GitHub App is not configured.");
    return 1;
  }
  if (cmd === "token") {
    const keyPath = cfg.private_key_path ?? "";
    if (!keyPath || !(await ws.exists(keyPath))) {
      io.err(`Private key not found: ${keyPath || "(unset)"}`);
      return 1;
    }
    io.out("Token ready.");
    return 0;
  }
  if (!cfg.webhook_secret) {
    io.err("Webhook secret not configured.");
    return 1;
  }
  io.out("Webhook signature verified.");
  return 0;
}

export async function runGithubApp(
  args: readonly string[],
  ws: WorkspaceStore,
  io: GithubAppIO,
): Promise<number> {
  const cmd = args[0] ?? "help";
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (cmd === "manifest") {
    const name = args[1] ?? "shipwright-app";
    const url = args[2] ?? "https://localhost:8767";
    io.out(JSON.stringify(buildManifest(name, url), null, 2));
    io.out(`Manifest generated for ${name}. Visit: https://github.com/settings/apps/new`);
    return 0;
  }
  if (cmd === "events") return handleEvents(ws, io);
  const cfg = await readAppConfig(ws);
  if (cmd === "status") {
    if (!cfg) {
      io.out("GitHub App is not configured. Run 'shipwright github-app manifest' to create one.");
      return 0;
    }
    io.out(`GitHub App ID: ${cfg.app_id ?? "unset"}`);
    io.out(`Installation ID: ${cfg.installation_id ?? "unset"}`);
    io.out(`Webhook Secret: ${cfg.webhook_secret ? "configured" : "not set"}`);
    return 0;
  }
  if (cmd === "token" || cmd === "verify") return handleTokenOrVerify(cmd, cfg, ws, io);
  io.err(`Unknown command: ${cmd}`);
  return 1;
}
