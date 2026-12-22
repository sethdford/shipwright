import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anyOf } from "../../shared/kernel/text";

/** Tokens an agent must never see (rule F9): it cannot push, comment or merge from a benchmark run. */
const WITHHELD =
  /^(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|SHIPWRIGHT_GITHUB_TOKEN)$/;

/** Operator credential, config and proxy vars that must never reach a benchmark arm. */
const ARM_STRIPPED = anyOf([
  /^GH_(CONFIG_DIR|HOST)$/,
  /^XDG_(CONFIG|DATA|CACHE|STATE)_HOME$/,
  /^GIT_CONFIG_(GLOBAL|SYSTEM|PARAMETERS|COUNT)$/,
  /^GIT_CONFIG_(KEY|VALUE)_\d+$/,
  /^(GIT_ASKPASS|SSH_ASKPASS|SSH_AUTH_SOCK|GIT_SSH|GIT_SSH_COMMAND|NETRC)$/,
  /^(HTTP|HTTPS|ALL|NO)_PROXY$/,
  /^(http|https|all|no)_proxy$/,
]);

const FALLBACK_PROXY = "http://127.0.0.1:9";
const MAX_BLOCKED_LOG = 200;

/** The parent environment without GitHub tokens, plus the arm's own variables. */
export function agentEnv(
  parent: Readonly<Record<string, string | undefined>>,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value !== undefined && !WITHHELD.test(name)) env[name] = value;
  }
  return { ...env, ...extra };
}

export interface ArmSandbox {
  readonly env: Record<string, string>;
  readonly home: string;
  readonly ghConfigDir: string;
  blockedRequests(): readonly string[];
  cleanup(): Promise<void>;
}

interface DenyProxy {
  readonly url: string;
  blocked(): readonly string[];
  close(): Promise<void>;
}

function noProxyList(parent: Readonly<Record<string, string | undefined>>): string {
  const hosts = ["api.anthropic.com", "localhost", "127.0.0.1"];
  const raw = parent.ANTHROPIC_BASE_URL;
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.hostname &&
        !hosts.includes(parsed.hostname)
      ) {
        hosts.push(parsed.hostname);
      }
    } catch {
      // Ignore malformed ANTHROPIC_BASE_URL; do not widen NO_PROXY.
    }
  }
  return hosts.join(",");
}

async function startDenyProxy(): Promise<DenyProxy> {
  const seen: string[] = [];
  const record = (target: string) => {
    if (seen.length < MAX_BLOCKED_LOG) seen.push(`proxy-blocked ${target}`);
  };
  const server: Server = createServer((req, res) => {
    record(req.url || req.headers.host || "unknown");
    res.writeHead(403, { "Content-Type": "text/plain", Connection: "close" });
    res.end("network access blocked by shipwright bench sandbox\n");
  });
  server.on("connect", (req, socket) => {
    record(`https://${req.url || "unknown"}`);
    socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  });
  try {
    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") resolve(addr.port);
        else reject(new Error("proxy failed to bind"));
      });
    });
    return {
      url: `http://127.0.0.1:${port}`,
      blocked: () => [...seen],
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  } catch {
    server.close();
    return { url: FALLBACK_PROXY, blocked: () => [], close: async () => {} };
  }
}

function buildIsolatedEnv(
  parent: Readonly<Record<string, string | undefined>>,
  extra: Readonly<Record<string, string>>,
  home: string,
  ghConfigDir: string,
  proxyUrl: string,
): Record<string, string> {
  const base = agentEnv(parent);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) {
    if (!ARM_STRIPPED.test(name)) env[name] = value;
  }
  const noProxy = noProxyList(parent);
  return {
    ...env,
    ...extra,
    HOME: home,
    GH_CONFIG_DIR: ghConfigDir,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
    NO_PROXY: noProxy,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    all_proxy: proxyUrl,
    no_proxy: noProxy,
  };
}

/**
 * Isolates a single benchmark arm: private HOME, empty GH_CONFIG_DIR and XDG dirs, global/system
 * git config and credential prompts disabled, and outbound HTTP/HTTPS routed through a local
 * 403 deny-proxy (allowlisting only the LLM API host and loopback).
 */
export async function startArmSandbox(
  parent: Readonly<Record<string, string | undefined>>,
  extra: Readonly<Record<string, string>> = {},
): Promise<ArmSandbox> {
  const home = await mkdtemp(join(tmpdir(), "sw-bench-home-"));
  const ghConfigDir = join(home, ".gh-config");
  await Promise.all([
    mkdir(ghConfigDir, { recursive: true, mode: 0o700 }),
    mkdir(join(home, ".config"), { recursive: true, mode: 0o700 }),
    mkdir(join(home, ".local", "share"), { recursive: true, mode: 0o700 }),
    mkdir(join(home, ".local", "state"), { recursive: true, mode: 0o700 }),
    mkdir(join(home, ".cache"), { recursive: true, mode: 0o700 }),
  ]);
  const proxy = await startDenyProxy();
  const env = buildIsolatedEnv(parent, extra, home, ghConfigDir, proxy.url);
  return {
    env,
    home,
    ghConfigDir,
    blockedRequests: () => proxy.blocked(),
    cleanup: async () => {
      await proxy.close().catch(() => {});
      await rm(home, { recursive: true, force: true }).catch(() => {});
    },
  };
}
