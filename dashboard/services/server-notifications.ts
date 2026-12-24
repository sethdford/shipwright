/** Webhook notification config and event dispatcher for dashboard/server.ts. */
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DaemonEvent, NotificationConfig } from "../types/server.js";

function readNotifFile(filePath: string, readFileOr: (p: string, fb: string) => string): NotificationConfig {
  try {
    if (existsSync(filePath)) {
      return JSON.parse(readFileOr(filePath, '{"enabled":false,"webhooks":[]}'));
    }
  } catch {
    /* ignore */
  }
  return { enabled: false, webhooks: [] };
}

function writeNotifFile(filePath: string, dir: string, config: NotificationConfig): void {
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = `${filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(config, null, 2));
    renameSync(tmp, filePath);
  } catch {
    /* ignore */
  }
}

async function dispatchWebhooks(
  config: NotificationConfig,
  eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  for (const webhook of config.webhooks) {
    if (!webhook.events.includes("all") && !webhook.events.includes(eventType)) continue;
    try {
      await fetch(webhook.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: eventType, timestamp: new Date().toISOString(), ...payload }),
      });
    } catch {
      /* non-fatal */
    }
  }
}

function notifyFreshEvents(
  fresh: DaemonEvent[],
  send: (eventType: string, payload: Record<string, unknown>) => Promise<void>,
): void {
  for (const evt of fresh) {
    const e = evt as Record<string, unknown>;
    const type = String(e.type || "");
    if (type === "pipeline.completed") {
      const result = e.result === "failure" ? "pipeline.failed" : "pipeline.completed";
      void send(result, { issue: e.issue, result: e.result, duration_s: e.duration_s, ts: e.ts });
    }
    if (type.includes("failed") && !type.includes("pipeline")) {
      void send("stage.failed", { issue: e.issue, stage: e.stage, ts: e.ts });
    }
  }
}

const isOn = (config: NotificationConfig) => config.enabled && config.webhooks.length > 0;
const keyOf = (e: DaemonEvent): string => `${e.ts}:${e.type}:${e.issue ?? ""}:${e.stage ?? ""}`;

export interface NotificationService {
  /** Looks for new events when anyone asked to be told, also while nobody has the page open. */
  lookForNews(): Promise<void>;
  loadNotificationConfig(): NotificationConfig;
  saveNotificationConfig(config: NotificationConfig): void;
  sendNotifications(eventType: string, payload: Record<string, unknown>): Promise<void>;
  checkAndNotifyNewEvents(): void;
}

/** Each call answers with what is new since the call before it. */
function newsReader(readEvents: () => DaemonEvent[]): () => DaemonEvent[] {
  let known: Set<string> | null = null;
  return () => {
    const events = readEvents();
    const before = known;
    known = new Set(events.map(keyOf));
    // The first look only learns what already happened: nobody wants last week's news again.
    return before ? events.filter((e) => !before.has(keyOf(e))) : [];
  };
}

export function createNotificationService(opts: {
  home: string;
  readEvents: () => DaemonEvent[];
  refresh: () => Promise<void>;
  readFileOr: (p: string, fb: string) => string;
}): NotificationService {
  const dir = join(opts.home, ".shipwright");
  const filePath = join(dir, "notifications.json");
  let notified = new Set<string>();
  const loadNotificationConfig = () => readNotifFile(filePath, opts.readFileOr);

  const sendNotifications = async (eventType: string, payload: Record<string, unknown>) => {
    const config = loadNotificationConfig();
    if (!isOn(config)) return;
    const key = `${eventType}:${payload.issue || ""}:${payload.ts || ""}`;
    if (notified.has(key)) return;
    notified.add(key);
    if (notified.size > 500) notified = new Set(Array.from(notified).slice(-250));
    await dispatchWebhooks(config, eventType, payload);
  };

  const newEvents = newsReader(opts.readEvents);
  const checkAndNotifyNewEvents = () => notifyFreshEvents(newEvents(), sendNotifications);

  return {
    loadNotificationConfig,
    saveNotificationConfig: (cfg) => writeNotifFile(filePath, dir, cfg),
    sendNotifications,
    checkAndNotifyNewEvents,
    lookForNews: async () => {
      if (!isOn(loadNotificationConfig())) return;
      await opts.refresh();
      checkAndNotifyNewEvents();
    },
  };
}
