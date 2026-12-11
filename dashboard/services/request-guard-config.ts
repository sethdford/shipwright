// Pure config/token loading helpers for dashboard/services/request-guard.ts.

export interface GuardConfig {
  /** Shared fleet token (SHIPWRIGHT_FLEET_TOKEN). Empty when none is configured. */
  readonly fleetToken: string;
  /** Address the server binds to. */
  readonly host: string;
  /** Exact origins allowed for CORS and for mutating browser requests. */
  readonly allowedOrigins: readonly string[];
  /** Hostnames (with IPv6 brackets) a loopback-bound server answers to. */
  readonly allowedHosts: readonly string[];
  /** Mark the session cookie Secure (an https origin is allowed, or SW_DASHBOARD_SECURE_COOKIE=1). */
  readonly secureCookie: boolean;
}

export type Env = Readonly<Record<string, string | undefined>>;

export const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
export const LOOPBACK_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.has(host.toLowerCase());
}

/** Fleet worker routes: claims, connect presence and CI webhooks. Browsers never call these. */
export function isFleetRoute(pathname: string): boolean {
  return (
    pathname === "/api/claim" ||
    pathname === "/api/claim/release" ||
    pathname.startsWith("/api/connect/") ||
    pathname === "/api/webhook/ci"
  );
}

/**
 * The fleet token from SHIPWRIGHT_FLEET_TOKEN, else the file named by SHIPWRIGHT_FLEET_TOKEN_FILE
 * (trimmed). A named file that cannot be read or is empty is an error, never "no token".
 */
export function readFleetToken(
  env: Env,
  readFile: (path: string) => string,
): { token: string; error?: undefined } | { token?: undefined; error: string } {
  const fromEnv = (env.SHIPWRIGHT_FLEET_TOKEN ?? "").trim();
  if (fromEnv) return { token: fromEnv };
  const path = env.SHIPWRIGHT_FLEET_TOKEN_FILE;
  if (!path) return { token: "" };
  let token: string;
  try {
    token = readFile(path).trim();
  } catch {
    return { error: `cannot read SHIPWRIGHT_FLEET_TOKEN_FILE (${path})` };
  }
  return token
    ? { token }
    : { error: `SHIPWRIGHT_FLEET_TOKEN_FILE (${path}) is empty` };
}

export function loadGuardConfig(
  env: Env,
  host: string,
  port: number,
): GuardConfig {
  const extra: string[] = [];
  const extraHosts: string[] = [];
  for (const raw of (env.SW_DASHBOARD_ORIGINS ?? "").split(",")) {
    let url: URL;
    try {
      url = new URL(raw.trim());
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    if (!extra.includes(url.origin)) extra.push(url.origin);
    if (!extraHosts.includes(url.hostname)) extraHosts.push(url.hostname);
  }
  return {
    fleetToken: (env.SHIPWRIGHT_FLEET_TOKEN ?? "").trim(),
    host,
    allowedOrigins: [
      `http://localhost:${port}`,
      `http://127.0.0.1:${port}`,
      `http://[::1]:${port}`,
      ...extra,
    ],
    allowedHosts: [...LOOPBACK_HOSTNAMES, ...extraHosts],
    secureCookie:
      env.SW_DASHBOARD_SECURE_COOKIE === "1" ||
      extra.some((o) => o.startsWith("https://")),
  };
}
