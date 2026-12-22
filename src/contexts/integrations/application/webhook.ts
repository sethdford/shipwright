/**
 * Port of `scripts/sw-webhook.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { generateHexSecret, parseWebhookEvent } from "../domain/webhook";

export interface WebhookIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright webhook — GitHub Webhook Receiver & event dispatcher",
  "",
  "USAGE",
  "  shipwright webhook <command> [args]",
  "",
  "COMMANDS",
  "  status               Show webhook server status and configuration",
  "  secret <show|regenerate>  Show or regenerate HMAC webhook secret",
  "  logs                 Show recent webhook receiver logs",
  "  process <ev> <json>  Process a webhook event payload",
  "  help                 Show this help message",
].join("\n");

function secretPath(ws: WorkspaceStore): string {
  return `${ws.home}/.shipwright/webhook-secret`;
}

function makeSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return generateHexSecret(bytes);
}

async function handleSecret(action: string, ws: WorkspaceStore, io: WebhookIO): Promise<number> {
  const path = secretPath(ws);
  if (action === "regenerate") {
    const fresh = makeSecret();
    await ws.writeText(path, `${fresh}\n`);
    io.out(`Webhook secret regenerated: ${fresh}`);
    return 0;
  }
  const existing = (await ws.readText(path))?.trim();
  if (existing && existing.length >= 32) {
    io.out(existing);
    return 0;
  }
  const created = makeSecret();
  await ws.writeText(path, `${created}\n`);
  io.out(created);
  return 0;
}

async function handleStatusAndLogs(
  sub: string,
  ws: WorkspaceStore,
  io: WebhookIO,
): Promise<number> {
  if (sub === "status") {
    const pid = (await ws.readText(`${ws.home}/.shipwright/webhook.pid`))?.trim();
    const port = ws.env.WEBHOOK_PORT ?? "8788";
    const running = Boolean(pid);
    io.out(
      [
        running ? `Webhook server is running (PID ${pid})` : "Webhook server is NOT running",
        "Configuration:",
        `  Port:   ${port}`,
        `  Secret: ${secretPath(ws)}`,
      ].join("\n"),
    );
    return 0;
  }
  const log = await ws.readText(`${ws.home}/.shipwright/webhook.log`);
  io.out(log?.trim() ? log.trim() : "No webhook logs found.");
  return 0;
}

async function handleProcess(
  args: readonly string[],
  ws: WorkspaceStore,
  io: WebhookIO,
): Promise<number> {
  const [, eventType, payload] = args;
  if (!eventType || !payload) {
    io.err("Usage: shipwright webhook process <event> <json>");
    return 1;
  }
  const summary = parseWebhookEvent(eventType, payload);
  if (!summary) {
    io.err("Invalid webhook JSON payload");
    return 1;
  }
  const evLine = `${JSON.stringify({ type: "webhook.received", ...summary, ts: new Date().toISOString() })}\n`;
  const evPath = `${ws.home}/.shipwright/events.jsonl`;
  const prev = (await ws.readText(evPath)) ?? "";
  await ws.writeText(evPath, `${prev}${evLine}`);
  io.out(
    summary.shouldDispatch ? `PROCESSED issue #${summary.issueNumber}` : `IGNORED ${summary.event}`,
  );
  return 0;
}

export async function runWebhook(
  args: readonly string[],
  ws: WorkspaceStore,
  io: WebhookIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "status" || sub === "logs") {
    return handleStatusAndLogs(sub, ws, io);
  }
  if (sub === "secret") return handleSecret(args[1] ?? "show", ws, io);
  if (sub === "process") return handleProcess(args, ws, io);
  io.err(`Unknown command: ${sub}`);
  return 1;
}
