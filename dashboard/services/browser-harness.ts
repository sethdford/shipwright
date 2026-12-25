// What the browser tests share: a real Chromium, the live dashboard and the built website.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { extname, join } from "node:path";
import type { Browser } from "playwright-core";

const CHROME_CANDIDATES = [
  process.env.SHIPWRIGHT_PROOF_CHROMIUM,
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter((p): p is string => Boolean(p));

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".png": "image/png",
};

/** Chromium now and then hangs while it starts on a busy machine, so one start may take this long, twice. */
const LAUNCH_MS = 20_000;

/** The computer's Chromium, or null where there is none. One that is there and does not start is an error. */
export async function launchBrowser(): Promise<Browser | null> {
  const { chromium } = await import("playwright-core");
  const executablePath = CHROME_CANDIDATES.find((p) => existsSync(p)) ?? chromium.executablePath();
  if (!existsSync(executablePath)) return null;
  const launch = () => chromium.launch({ headless: true, executablePath, timeout: LAUNCH_MS });
  return await launch().catch(launch);
}

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createNetServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => res(p));
    });
  });
}

/** Waits for the dashboard that `start` runs on a free port, with `home` as its home folder. */
export async function startDashboard(
  home: string,
  start: (env: Record<string, string | undefined>) => ChildProcess,
): Promise<{ proc: ChildProcess; url: string }> {
  const port = await freePort();
  const proc = start({ PATH: process.env.PATH, HOME: home, SHIPWRIGHT_DASHBOARD_PORT: String(port) });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const health = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2_000) });
      if (health.ok) return { proc, url };
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill("SIGKILL");
  throw new Error("the dashboard server did not start within 20 seconds");
}

/** Ends the dashboard and removes its home folder, into which a command it started may still write. */
export async function endDashboard(proc: ChildProcess | null, home: string): Promise<void> {
  proc?.kill("SIGKILL");
  for (let tries = 100; ; tries--) {
    try {
      rmSync(home, { recursive: true, force: true });
      return;
    } catch (error) {
      if (tries === 0) throw error;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

/** Serves the built website under /shipwright/, as GitHub Pages does. */
export function startStaticSite(root: string): Promise<{ server: Server; url: string }> {
  return new Promise((res) => {
    const server = createHttpServer((req, reply) => {
      const raw = (req.url || "/").split("?")[0] ?? "/";
      const clean = raw.replace(/^\/shipwright(\/|$)/, "/");
      let file = join(root, clean === "/" ? "index.html" : clean);
      if (existsSync(join(file, "index.html"))) file = join(file, "index.html");
      if (!existsSync(file)) {
        reply.writeHead(404);
        reply.end("not found");
        return;
      }
      reply.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
      reply.end(readFileSync(file));
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      res({ server, url: `http://127.0.0.1:${port}/shipwright/` });
    });
  });
}
