import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { GithubAppPort } from "../ports";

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
  "  verify <body-file> <signature> Check the signature of a webhook that GitHub sent",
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
  const received = (await ws.runEvents()).filter((e) => e.type === "webhook.enqueued");
  if (received.length === 0) {
    io.out("No webhook events recorded yet.");
    return 0;
  }
  io.out("Recent Webhook Events");
  for (const e of received.slice(-20)) {
    io.out(`  ${e.ts}  ${e.event ?? "event"}  ${e.runId ?? ""}  ${e.status ?? ""}`.trimEnd());
  }
  return 0;
}

async function handleToken(
  cfg: GithubAppConfig | null,
  ws: WorkspaceStore,
  app: GithubAppPort,
  io: GithubAppIO,
): Promise<number> {
  if (!cfg) {
    io.err("GitHub App is not configured.");
    return 1;
  }
  const keyPath = cfg.private_key_path ?? "";
  const privateKey = keyPath ? await ws.readText(keyPath) : null;
  if (!privateKey) {
    io.err(`Private key not found: ${keyPath || "(unset)"}`);
    return 1;
  }
  if (!cfg.app_id || !cfg.installation_id) {
    io.err("github-app.json needs app_id and installation_id.");
    return 1;
  }
  const token = await app.installationToken({
    appId: String(cfg.app_id),
    installationId: String(cfg.installation_id),
    privateKey,
  });
  if (!token.ok) {
    io.err(`GitHub gave no token: ${token.error.message}`);
    return 1;
  }
  io.out(token.value);
  return 0;
}

/** The secret from the places where the dashboard looks, then from the app's own settings. */
async function webhookSecret(ws: WorkspaceStore, cfg: GithubAppConfig | null): Promise<string> {
  const file = await ws.readText(`${ws.home}/.shipwright/webhook-secret`);
  return (
    ws.env.SHIPWRIGHT_WEBHOOK_SECRET?.trim() || file?.trim() || cfg?.webhook_secret?.trim() || ""
  );
}

async function handleVerify(
  args: readonly string[],
  cfg: GithubAppConfig | null,
  ws: WorkspaceStore,
  app: GithubAppPort,
  io: GithubAppIO,
): Promise<number> {
  const [, bodyPath, signature] = args;
  if (!bodyPath || !signature) {
    io.err("Usage: shipwright github-app verify <body-file> <sha256=signature>");
    return 1;
  }
  const secret = await webhookSecret(ws, cfg);
  if (!secret) {
    io.err("Webhook secret not configured.");
    return 1;
  }
  const body = await ws.readText(bodyPath);
  if (body === null) {
    io.err(`Could not read the webhook body: ${bodyPath}`);
    return 1;
  }
  if (!app.signatureMatches(body, signature, secret)) {
    io.err("The signature does not belong to this body.");
    return 1;
  }
  io.out("Webhook signature verified.");
  return 0;
}

export async function runGithubApp(
  args: readonly string[],
  ws: WorkspaceStore,
  app: GithubAppPort,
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
  if (cmd === "token") return handleToken(cfg, ws, app, io);
  if (cmd === "verify") return handleVerify(args, cfg, ws, app, io);
  io.err(`Unknown command: ${cmd}`);
  return 1;
}
