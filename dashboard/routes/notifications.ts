import { existsSync } from "node:fs";
import { CORS_HEADERS } from "../middleware/constants.js";
import type { NotificationConfig } from "../types/index.js";

export interface RBACConfig {
  default_role: "admin" | "operator" | "viewer";
  users: Record<string, "admin" | "operator" | "viewer">;
}

export interface NotificationRouteDeps {
  auditLogFile: string;
  readFileOr: (path: string, fallback: string) => string;
  loadNotificationConfig: () => NotificationConfig;
  saveNotificationConfig: (cfg: NotificationConfig) => void;
  validateWebhookUrl: (url: string) => { ok: true; url: string } | { ok: false; error: string };
  sendNotifications: (event: string, data: Record<string, unknown>) => Promise<void>;
  loadRBACConfig: () => RBACConfig | null;
  saveRBACConfig: (cfg: RBACConfig) => void;
  appendAuditLog: (action: string, details: Record<string, unknown>) => void;
}

function jsonRes(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

async function handleNotificationWebhooks(
  req: Request,
  pathname: string,
  deps: NotificationRouteDeps,
): Promise<Response | null> {
  if (pathname === "/api/notifications/webhook" && req.method === "POST") {
    try {
      const body = (await req.json()) as { url: string; label?: string; events?: string[] };
      if (!body.url) throw new Error("url is required");
      const check = deps.validateWebhookUrl(body.url);
      if (!check.ok) throw new Error(check.error);
      const config = deps.loadNotificationConfig();
      config.webhooks.push({
        url: check.url,
        label: body.label || new URL(check.url).hostname,
        events: body.events || ["all"],
        created_at: new Date().toISOString(),
      });
      config.enabled = true;
      deps.saveNotificationConfig(config);
      return jsonRes({ ok: true });
    } catch (err) {
      return jsonRes({ error: String(err) }, 400);
    }
  }
  if (pathname === "/api/notifications/webhook" && req.method === "DELETE") {
    try {
      const body = (await req.json()) as { url: string };
      const config = deps.loadNotificationConfig();
      config.webhooks = config.webhooks.filter((w) => w.url !== body.url);
      if (config.webhooks.length === 0) config.enabled = false;
      deps.saveNotificationConfig(config);
      return jsonRes({ ok: true });
    } catch (err) {
      return jsonRes({ error: String(err) }, 400);
    }
  }
  return null;
}

async function handleNotifications(
  req: Request,
  pathname: string,
  deps: NotificationRouteDeps,
): Promise<Response | null> {
  if (pathname === "/api/notifications/config" && req.method === "GET") {
    return jsonRes(deps.loadNotificationConfig());
  }
  if (pathname === "/api/notifications/config" && req.method === "POST") {
    try {
      const body = (await req.json()) as Partial<NotificationConfig>;
      const current = deps.loadNotificationConfig();
      if (body.enabled !== undefined) current.enabled = body.enabled;
      if (body.webhooks) {
        for (const wh of body.webhooks) {
          const check = deps.validateWebhookUrl(wh.url || "");
          if (!check.ok) throw new Error(check.error);
        }
        current.webhooks = body.webhooks;
      }
      deps.saveNotificationConfig(current);
      return jsonRes({ ok: true, config: current });
    } catch (err) {
      return jsonRes({ error: String(err) }, 400);
    }
  }
  if (pathname === "/api/notifications/webhook") return handleNotificationWebhooks(req, pathname, deps);
  if (pathname === "/api/notifications/test" && req.method === "POST") {
    await deps.sendNotifications("test", { message: "Test notification from Fleet Command" });
    return jsonRes({ ok: true });
  }
  return null;
}

export async function handleNotificationsAndRbacRoute(
  req: Request,
  pathname: string,
  deps: NotificationRouteDeps,
): Promise<Response | null> {
  const notif = await handleNotifications(req, pathname, deps);
  if (notif) return notif;
  if (pathname === "/api/rbac" && req.method === "GET") {
    return jsonRes(deps.loadRBACConfig() ?? { default_role: "viewer", users: {} });
  }
  if (pathname === "/api/rbac" && req.method === "POST") {
    try {
      const body = (await req.json()) as Partial<RBACConfig>;
      const current: RBACConfig = deps.loadRBACConfig() ?? { default_role: "viewer", users: {} };
      if (body.default_role) current.default_role = body.default_role;
      if (body.users) current.users = { ...current.users, ...body.users };
      deps.saveRBACConfig(current);
      deps.appendAuditLog("rbac-update", { changes: body });
      return jsonRes({ ok: true, config: current });
    } catch (err) {
      return jsonRes({ error: String(err) }, 400);
    }
  }
  if (pathname === "/api/audit-log" && req.method === "GET") {
    const entries: Array<Record<string, unknown>> = [];
    if (existsSync(deps.auditLogFile)) {
      const content = deps.readFileOr(deps.auditLogFile, "").trim();
      for (const line of content ? content.split("\n") : []) {
        try { entries.push(JSON.parse(line)); } catch { /* ignore */ }
      }
    }
    entries.reverse();
    return jsonRes({ entries: entries.slice(0, 100) });
  }
  return null;
}
