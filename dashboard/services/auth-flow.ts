// Sign-in helpers for the dashboard: OAuth `state` (CSRF on the OAuth callback) and single-use
// join tokens. No file or network I/O; server.ts owns persistence.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const OAUTH_STATE_COOKIE = "oauth_state";

/** The `oauth_state` cookie value, or null. */
export function oauthStateFromCookie(cookie: string | null): string | null {
  const match = (cookie ?? "").match(/(?:^|;\s*)oauth_state=([0-9a-f]+)/);
  return match?.[1] ?? null;
}

const digest = (s: string): Buffer =>
  createHash("sha256").update(s, "utf8").digest();

/**
 * Issued OAuth states. A state is random, bound to the browser by an HttpOnly cookie, expires
 * after `ttlMs`, and is single use: consume() deletes it whether or not the check passes.
 */
export class OAuthStateStore {
  private readonly issued = new Map<string, number>();

  constructor(private readonly ttlMs = 10 * 60 * 1000) {}

  issue(now: number): string {
    for (const [s, at] of this.issued)
      if (now - at > this.ttlMs) this.issued.delete(s);
    const state = randomBytes(32).toString("hex");
    this.issued.set(state, now);
    return state;
  }

  /** True only when the query state equals the cookie state and was issued here, unexpired. */
  consume(
    cookieState: string | null,
    queryState: string | null,
    now: number,
  ): boolean {
    if (!cookieState || !queryState) return false;
    const issuedAt = this.issued.get(cookieState);
    this.issued.delete(cookieState);
    if (issuedAt === undefined || now - issuedAt > this.ttlMs) return false;
    return timingSafeEqual(digest(cookieState), digest(queryState));
  }
}

export type JoinRedemption =
  | { ok: true; entry: Record<string, unknown> }
  | { ok: false; reason: "unknown" | "used" };

/** Constant-time string comparison via SHA-256 digests so token length and bytes do not leak. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  return timingSafeEqual(digest(a), digest(b));
}

/** Looks up a token key in a map using constant-time comparison across all entries. */
export function lookupConstantTime<T>(
  entries: ReadonlyMap<string, T>,
  token: string,
): [string, T] | undefined {
  if (!token) return undefined;
  let found: [string, T] | undefined;
  for (const pair of entries) {
    if (constantTimeEqual(pair[0], token)) found = pair;
  }
  return found;
}

/** Marks a join token used (mutating `tokens`), refusing unknown or already-used tokens. */
export function redeemJoinToken(
  tokens: Array<Record<string, unknown>>,
  token: string,
  nowIso: string,
): JoinRedemption {
  if (!token) return { ok: false, reason: "unknown" };
  let entry: Record<string, unknown> | undefined;
  for (const t of tokens) {
    if (typeof t.token === "string" && constantTimeEqual(t.token, token))
      entry = t;
  }
  if (!entry) return { ok: false, reason: "unknown" };
  if (entry.used === true) return { ok: false, reason: "used" };
  entry.used = true;
  entry.used_at = nowIso;
  return { ok: true, entry };
}

export interface JoinTokenMetadata {
  readonly label: string;
  readonly max_workers: number;
  readonly created_at: string;
  readonly used: boolean;
  readonly used_at?: string;
  readonly worker_id?: string;
}

/** Strips raw secret tokens before returning join-token listings to the UI ("shown once"). */
export function sanitizeJoinTokenMetadata(
  tokens: readonly Record<string, unknown>[],
): JoinTokenMetadata[] {
  return tokens.map((t) => ({
    label: typeof t.label === "string" ? t.label : "",
    max_workers: typeof t.max_workers === "number" ? t.max_workers : 4,
    created_at: typeof t.created_at === "string" ? t.created_at : "",
    used: t.used === true,
    ...(typeof t.used_at === "string" ? { used_at: t.used_at } : {}),
    ...(typeof t.worker_id === "string" ? { worker_id: t.worker_id } : {}),
  }));
}

export interface WorkerCredentialRecord {
  readonly id: string;
  readonly label: string;
  readonly max_workers: number;
  readonly token_hash: string;
  readonly enrolled_at: string;
  readonly hostname?: string;
}

export function hashWorkerToken(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/** Mints a per-worker credential; only its SHA-256 hash is stored in the returned record. */
export function issueWorkerCredential(
  label: string,
  maxWorkers: number,
  nowIso: string,
  hostname?: string,
): { credential: string; record: WorkerCredentialRecord } {
  const id = `wrk_${randomBytes(8).toString("hex")}`;
  const credential = `sww_${randomBytes(32).toString("hex")}`;
  const record: WorkerCredentialRecord = {
    id,
    label,
    max_workers: maxWorkers,
    token_hash: hashWorkerToken(credential),
    enrolled_at: nowIso,
    ...(hostname ? { hostname } : {}),
  };
  return { credential, record };
}

/** Constant-time verification of a presented per-worker credential against stored hashes. */
export function verifyWorkerCredential(
  records: readonly WorkerCredentialRecord[],
  presented: string | null,
): WorkerCredentialRecord | null {
  if (!presented) return null;
  const presentedHash = hashWorkerToken(presented);
  let matched: WorkerCredentialRecord | null = null;
  for (const r of records) {
    if (
      typeof r.token_hash === "string" &&
      constantTimeEqual(r.token_hash, presentedHash)
    ) {
      matched = r;
    }
  }
  return matched;
}

/** In-memory sliding-window rate limiter for public token verification endpoints. */
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
  ) {}

  allow(key: string, now: number): boolean {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.maxRequests) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}
