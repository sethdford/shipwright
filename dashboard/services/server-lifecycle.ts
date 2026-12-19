/** Startup banner and graceful shutdown wiring for dashboard/server.ts. */
import type { AuthMode } from "../types/server.js";
import type { GuardConfig } from "./request-guard.js";

const CYAN = "\x1b[38;2;0;212;255m";
const GREEN = "\x1b[38;2;74;222;128m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const ULINE = "\x1b[4m";
const RESET = "\x1b[0m";

export function printStartupBanner(opts: {
  port: number;
  authMode: AuthMode;
  dashboardRepo: string;
  guard: GuardConfig;
  wsPushIntervalMs: number;
  watcherActive: boolean;
}): void {
  const authLabel =
    opts.authMode === "oauth"
      ? `${GREEN}\u25CF${RESET} Auth: GitHub OAuth (repo: ${opts.dashboardRepo})`
      : opts.authMode === "pat"
        ? `${GREEN}\u25CF${RESET} Auth: PAT-verified (repo: ${opts.dashboardRepo})`
        : `${DIM}\u25CB Auth: disabled (set GITHUB_PAT + DASHBOARD_REPO, or GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET + DASHBOARD_REPO)${RESET}`;

  console.log(`\n  ${CYAN}\u2693${RESET} ${BOLD}Shipwright Fleet Command${RESET}`);
  console.log(`  ${GREEN}\u25CF${RESET} Dashboard: ${ULINE}http://localhost:${opts.port}${RESET}`);
  console.log(`  ${GREEN}\u25CF${RESET} API:       ${ULINE}http://localhost:${opts.port}/api/status${RESET}`);
  console.log(`  ${GREEN}\u25CF${RESET} WebSocket: ${ULINE}ws://localhost:${opts.port}/ws${RESET} | ${ULINE}/ws/events${RESET}`);
  console.log(`  ${GREEN}\u25CF${RESET} Health:    ${ULINE}http://localhost:${opts.port}/api/health${RESET}`);
  console.log(`  ${authLabel}`);
  console.log(
    `  ${DIM}Fleet token: ${opts.guard.fleetToken ? "configured" : "not set (loopback only)"} | Allowed origins: ${opts.guard.allowedOrigins.join(", ")} (add more with SW_DASHBOARD_ORIGINS)${RESET}`,
  );
  console.log(
    `  ${DIM}Push interval: ${opts.wsPushIntervalMs}ms | File watcher: ${opts.watcherActive ? "active" : "fallback to interval"}${RESET}\n`,
  );
}

export function registerGracefulShutdown(opts: {
  intervals: ReturnType<typeof setInterval>[];
  onShutdown: () => void;
}): void {
  process.on("SIGINT", () => {
    for (const timer of opts.intervals) clearInterval(timer);
    opts.onShutdown();
    process.exit(0);
  });
}
