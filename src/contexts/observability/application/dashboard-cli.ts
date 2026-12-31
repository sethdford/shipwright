import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { dashboardFeed } from "./dashboard-feed";
import type { DashboardSources } from "./dashboard-sources";

export interface DashboardCliIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright dashboard — Launch or manage the Shipwright web dashboard",
  "",
  "USAGE: shipwright dashboard [start|stop|status|build|feed|help] [--port <port>] [--host <host>]",
  "",
  "COMMANDS:",
  "  start    Start the Bun dashboard server in the background",
  "  stop     Stop the running dashboard server",
  "  status   Show dashboard server status",
  "  build    Build dashboard frontend assets",
  "  feed     Print what the dashboard shows about runs, as JSON",
  "  help     Show this help message",
].join("\n");

interface DashboardFlags {
  readonly port: number;
  readonly host: string;
}

/** No port given means 8767. A port that is given and invalid is refused, never replaced. */
function parseFlags(
  args: readonly string[],
  env: WorkspaceStore["env"],
): Result<DashboardFlags, string> {
  let flag: string | undefined;
  let host = env.SW_DASHBOARD_HOST || "127.0.0.1";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--port") {
      flag = args[++i] ?? "";
    } else if (a === "--host" && args[i + 1]) {
      host = args[++i] ?? host;
    }
  }
  const raw = flag ?? (env.SHIPWRIGHT_DASHBOARD_PORT || "8767");
  const port = /^\d+$/.test(raw) ? Number(raw) : 0;
  if (port >= 1 && port <= 65535) return ok({ port, host });
  const source = flag === undefined ? "SHIPWRIGHT_DASHBOARD_PORT" : "--port";
  return err(`Invalid ${source}: '${raw}' (must be a whole number from 1 to 65535)`);
}

async function resolvePackageRoot(ws: WorkspaceStore): Promise<string> {
  if (ws.packageRoot && (await ws.exists(`${ws.packageRoot}/dashboard/server.ts`))) {
    return ws.packageRoot;
  }
  return ws.cwd;
}

async function isPidAlive(ws: WorkspaceStore, pid: string): Promise<boolean> {
  if (!/^\d+$/.test(pid)) return false;
  const res = await ws.run(["kill", "-0", pid], { timeoutMs: 2_000 });
  return res.exitCode === 0;
}

async function handleStatus(
  ws: WorkspaceStore,
  pidPath: string,
  io: DashboardCliIO,
): Promise<number> {
  const pid = (await ws.readText(pidPath))?.trim();
  if (!pid) {
    io.out("Dashboard is not running.");
    return 0;
  }
  if (await isPidAlive(ws, pid)) {
    io.out(`Dashboard running (pid ${pid})`);
    return 0;
  }
  await ws.remove(pidPath);
  io.out("Dashboard is not running (cleared stale pidfile).");
  return 0;
}

async function handleStop(
  ws: WorkspaceStore,
  pidPath: string,
  io: DashboardCliIO,
): Promise<number> {
  const pid = (await ws.readText(pidPath))?.trim();
  if (!pid) {
    io.out("Dashboard is not running.");
    return 0;
  }
  if (/^\d+$/.test(pid)) {
    await ws.run(["kill", "-TERM", pid], { timeoutMs: 3_000 });
  }
  await ws.remove(pidPath);
  io.out(`Dashboard stopped (pid ${pid}).`);
  return 0;
}

async function handleStart(
  args: readonly string[],
  ws: WorkspaceStore,
  pidPath: string,
  io: DashboardCliIO,
): Promise<number> {
  const flags = parseFlags(args, ws.env);
  if (!flags.ok) {
    io.err(flags.error);
    return 1;
  }
  const existing = (await ws.readText(pidPath))?.trim();
  if (existing && (await isPidAlive(ws, existing))) {
    io.out(`Dashboard is already running (pid ${existing}).`);
    return 0;
  }
  const { port, host } = flags.value;
  const pkgRoot = await resolvePackageRoot(ws);
  const serverPath = `${pkgRoot}/dashboard/server.ts`;
  if (!(await ws.exists(serverPath))) {
    io.err(`Dashboard server not found at ${serverPath}`);
    return 1;
  }
  if (!ws.spawnDetached) {
    io.out(`Run \`bun ${serverPath} ${port}\` to launch the live dashboard server.`);
    return 0;
  }
  const logPath = `${ws.home}/.shipwright/dashboard.log`;
  const pid = await ws.spawnDetached(["bun", serverPath, String(port)], {
    cwd: pkgRoot,
    logPath,
    env: { SHIPWRIGHT_DASHBOARD_PORT: String(port), SW_DASHBOARD_HOST: host },
  });
  await ws.writeText(pidPath, `${pid}\n`);
  io.out(`Dashboard started at http://${host}:${port} (pid ${pid}, log: ${logPath})`);
  return 0;
}

function cmdFor(first: string | undefined) {
  if (!first) return "status";
  if (first.startsWith("--")) return "start";
  return first;
}

export async function runDashboardCli(
  args: readonly string[],
  ws: WorkspaceStore,
  io: DashboardCliIO,
  readDaemonState: DashboardSources["readDaemonState"],
  /** What else the page shows: memory, routing decisions and the merge verifier's model. */
  readKept: () => Promise<object> = async () => ({}),
): Promise<number> {
  const first = args[0];
  const cmd = cmdFor(first);
  if (cmd === "help" || first === "--help" || first === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  const pidPath = `${ws.home}/.shipwright/dashboard.pid`;
  if (cmd === "feed") {
    const sources = { runEvents: () => ws.runEvents(), readDaemonState };
    const [feed, kept] = await Promise.all([dashboardFeed(sources, new Date()), readKept()]);
    io.out(JSON.stringify({ ...feed, ...kept }));
    return 0;
  }
  if (cmd === "status") return handleStatus(ws, pidPath, io);
  if (cmd === "stop") return handleStop(ws, pidPath, io);
  if (cmd === "start") {
    const flagArgs = first && !first.startsWith("--") ? args.slice(1) : args;
    return handleStart(flagArgs, ws, pidPath, io);
  }
  if (cmd === "build") {
    const pkgRoot = await resolvePackageRoot(ws);
    const res = await ws.run(["bun", "run", "dashboard:prod"], { cwd: pkgRoot, timeoutMs: 60_000 });
    if (res.stdout) io.out(res.stdout.trim());
    if (res.exitCode !== 0 && res.stderr) io.err(res.stderr.trim());
    return res.exitCode;
  }
  io.err(`Unknown command: ${cmd}`);
  return 1;
}
