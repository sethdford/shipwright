/** GitHub's webhooks: the dashboard receives and verifies them, this command acts on them. */
import type { AdapterError, WorkspaceStore } from "../../../shared/kernel/ports";
import type { Result } from "../../../shared/kernel/result";
import { generateHexSecret, parseWebhookEvent, type WebhookSummary } from "../domain/webhook";

export interface WebhookIO {
  out(line: string): void;
  err(line: string): void;
}

/** Records the event and wakes this machine's daemon. False when no daemon runs here. */
export type WakeDaemon = (event: WebhookSummary) => Promise<Result<boolean, AdapterError>>;

export const WEBHOOK_EVENT = "webhook.received";
const SECRET_FILE = ".shipwright/webhook-secret";
const SECRET_MODE = 0o600;

const HELP_TEXT = [
  "shipwright webhook — GitHub tells the daemon at once about new work",
  "",
  "USAGE",
  "  shipwright webhook <command> [args]",
  "",
  "COMMANDS",
  "  status               Show where GitHub must send its events, and the last one",
  "  secret <show|regenerate>  Show or regenerate the secret that signs them",
  "  logs                 Show the events that woke the daemon",
  "  process <ev> <json>  Act on one event, as the dashboard does for each it receives",
  "  help                 Show this help message",
].join("\n");

const secretPath = (ws: WorkspaceStore): string => `${ws.home}/${SECRET_FILE}`;

async function handleSecret(action: string, ws: WorkspaceStore, io: WebhookIO): Promise<number> {
  // A mistyped `regenerate` must not be read as `show`, which prints the secret.
  if (action !== "show" && action !== "regenerate") {
    io.err(
      `Unknown secret command: "${action}". Usage: shipwright webhook secret <show|regenerate>`,
    );
    return 1;
  }
  const path = secretPath(ws);
  const existing = (await ws.readText(path))?.trim() ?? "";
  if (action !== "regenerate" && existing.length >= 32) {
    io.out(existing);
    return 0;
  }
  const fresh = generateHexSecret(crypto.getRandomValues(new Uint8Array(32)));
  await ws.writeText(path, `${fresh}\n`, SECRET_MODE);
  io.out(action === "regenerate" ? `Webhook secret regenerated: ${fresh}` : fresh);
  return 0;
}

/** The events that woke the daemon, oldest first, one line each. */
export async function webhookLines(ws: WorkspaceStore): Promise<readonly string[]> {
  const received = (await ws.runEvents()).filter((e) => e.type === WEBHOOK_EVENT);
  return received.map(({ ts, event, action, issue, label }) => {
    const about = [`${event}.${action}`, issue ? `#${issue}` : "", label ?? ""];
    return `${ts}  ${about.filter(Boolean).join("  ")}`;
  });
}

async function handleStatus(ws: WorkspaceStore, io: WebhookIO): Promise<number> {
  const secret = ws.env.SHIPWRIGHT_WEBHOOK_SECRET?.trim() || (await ws.readText(secretPath(ws)));
  const last = (await webhookLines(ws)).at(-1);
  io.out("Receiver: POST /api/webhook/github on the dashboard (shipwright dashboard start)");
  io.out(
    secret?.trim()
      ? "Secret:   set"
      : "Secret:   NOT set, so every event is refused (shipwright webhook secret show)",
  );
  io.out(`Last:     ${last ?? "no event yet"}`);
  return 0;
}

async function handleProcess(
  [eventType, payload]: readonly string[],
  wake: WakeDaemon,
  io: WebhookIO,
): Promise<number> {
  if (!eventType || !payload) {
    io.err("Usage: shipwright webhook process <event> <json>");
    return 1;
  }
  const event = parseWebhookEvent(eventType, payload);
  if (!event) {
    io.err("Invalid webhook JSON payload");
    return 1;
  }
  const name = event.action === "" ? event.event : `${event.event}.${event.action}`;
  if (!event.wakes) {
    io.out(`Ignored ${name}: it brings no new work`);
    return 0;
  }
  const woken = await wake(event);
  if (!woken.ok) {
    io.err(`Could not wake the daemon: ${woken.error.message}`);
    return 1;
  }
  io.out(
    woken.value
      ? `Woke the daemon for ${name}`
      : `Noted ${name}, but no daemon runs on this machine (shipwright daemon start)`,
  );
  return 0;
}

export async function runWebhook(
  args: readonly string[],
  ws: WorkspaceStore,
  wake: WakeDaemon,
  io: WebhookIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "status") return handleStatus(ws, io);
  if (sub === "secret") return handleSecret(args[1] ?? "show", ws, io);
  if (sub === "process") return handleProcess(args.slice(1), wake, io);
  if (sub === "logs") {
    const lines = await webhookLines(ws);
    io.out(lines.length === 0 ? "No webhook events yet." : lines.slice(-50).join("\n"));
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}
