/** File-backed sessions, RBAC config, and audit log helpers for dashboard/server.ts. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RBACConfig, Session } from "../types/server.js";
import { type GuardConfig, sessionCookieAttributes } from "./request-guard.js";
import { resolveRole } from "./route-authz.js";

function atomicWriteJson(filePath: string, dir: string, payload: unknown): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload, null, 2));
  renameSync(tmp, filePath);
}

function readSessionsInto(filePath: string, sessions: Map<string, Session>): void {
  try {
    if (!existsSync(filePath)) return;
    const data = JSON.parse(readFileSync(filePath, "utf-8"));
    const now = Date.now();
    if (!data || typeof data !== "object") return;
    for (const [id, sess] of Object.entries(data)) {
      const s = sess as Session;
      if (s.expiresAt > now) sessions.set(id, s);
    }
  } catch {
    /* start fresh */
  }
}

function persistSessions(filePath: string, dir: string, sessions: Map<string, Session>): void {
  const obj: Record<string, Session> = {};
  for (const [id, sess] of sessions) obj[id] = sess;
  atomicWriteJson(filePath, dir, obj);
}

function lookupSession(
  cookie: string | null,
  sessions: Map<string, Session>,
  onExpire?: () => void,
): Session | null {
  if (!cookie) return null;
  const match = cookie.match(/fleet_session=([^;]+)/);
  if (!match) return null;
  const session = sessions.get(match[1]);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    sessions.delete(match[1]);
    onExpire?.();
    return null;
  }
  return session;
}

function readRbacFile(filePath: string): RBACConfig | null {
  try {
    if (!existsSync(filePath)) return null;
    const parsed = JSON.parse(readFileSync(filePath, "utf-8"));
    if (parsed && typeof parsed === "object") return parsed as RBACConfig;
  } catch {
    /* ignore */
  }
  return null;
}

function writeAuditLine(filePath: string, dir: string, action: string, details: Record<string, unknown>): void {
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const entry = JSON.stringify({
      ts: new Date().toISOString(),
      ts_epoch: Math.floor(Date.now() / 1000),
      ...details,
      action,
    });
    appendFileSync(filePath, `${entry}\n`);
  } catch {
    /* non-fatal */
  }
}

export interface SessionStore {
  readonly auditLogFile: string;
  loadSessions(): void;
  createSession(data: Omit<Session, "expiresAt">): string;
  getSession(req: Request): Session | null;
  getSessionFromCookie(cookie: string | null): Session | null;
  deleteSessionByCookie(cookie: string | null): void;
  sessionCookie(sessionId: string): string;
  clearSessionCookie(): string;
  loadRBACConfig(): RBACConfig | null;
  saveRBACConfig(config: RBACConfig): void;
  resolveUserRole(username: string, repoPermission: string | null): "viewer" | "operator" | "admin";
  appendAuditLog(action: string, details: Record<string, unknown>): void;
  auditActor(req: Request): string;
}

function deleteCookieSession(cookie: string | null, sessions: Map<string, Session>, save: () => void): void {
  const match = cookie?.match(/fleet_session=([^;]+)/);
  if (!match) return;
  sessions.delete(match[1]);
  save();
}

export function createSessionStore(opts: { home: string; guard: GuardConfig; sessionTtlMs: number }): SessionStore {
  const dir = join(opts.home, ".shipwright");
  const sessionsFile = join(dir, "sessions.json");
  const rbacFile = join(dir, "rbac.json");
  const auditLogFile = join(dir, "audit-log.jsonl");
  const sessions = new Map<string, Session>();
  const save = () => persistSessions(sessionsFile, dir, sessions);
  const getSession = (req: Request) => lookupSession(req.headers.get("cookie"), sessions, save);

  return {
    auditLogFile,
    loadSessions: () => readSessionsInto(sessionsFile, sessions),
    createSession: (data) => {
      const id = crypto.randomUUID();
      sessions.set(id, { ...data, expiresAt: Date.now() + opts.sessionTtlMs });
      save();
      return id;
    },
    getSession,
    getSessionFromCookie: (cookie) => lookupSession(cookie, sessions),
    deleteSessionByCookie: (cookie) => deleteCookieSession(cookie, sessions, save),
    sessionCookie: (id) => `fleet_session=${id}; ${sessionCookieAttributes(opts.guard)}; Max-Age=${Math.floor(opts.sessionTtlMs / 1000)}`,
    clearSessionCookie: () => `fleet_session=; ${sessionCookieAttributes(opts.guard)}; Max-Age=0`,
    loadRBACConfig: () => readRbacFile(rbacFile),
    saveRBACConfig: (cfg) => { try { atomicWriteJson(rbacFile, dir, cfg); } catch { /* ignore */ } },
    resolveUserRole: (username, perm) => resolveRole(readRbacFile(rbacFile), username, perm),
    appendAuditLog: (action, details) => writeAuditLine(auditLogFile, dir, action, details),
    auditActor: (req) => getSession(req)?.githubUser ?? "local",
  };
}
