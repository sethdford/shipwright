import type { WorkspaceStore } from "../../../shared/kernel/ports";

export interface DashboardCliIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright dashboard — Launch or manage the Shipwright web dashboard",
  "",
  "USAGE: shipwright dashboard [start|stop|status|build|help] [--port <port>]",
  "",
  "COMMANDS:",
  "  start    Start the Bun dashboard server",
  "  stop     Stop the running dashboard server",
  "  status   Show dashboard server status",
  "  build    Build dashboard frontend assets",
  "  help     Show this help message",
].join("\n");

export async function runDashboardCli(
  args: readonly string[],
  ws: WorkspaceStore,
  io: DashboardCliIO,
): Promise<number> {
  const cmd = args[0] ?? "status";
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  const pidPath = `${ws.home}/.shipwright/dashboard.pid`;
  if (cmd === "status") {
    const pid = (await ws.readText(pidPath))?.trim();
    io.out(pid ? `Dashboard running (pid ${pid})` : "Dashboard is not running.");
    return 0;
  }
  if (cmd === "stop") {
    if (!(await ws.exists(pidPath))) {
      io.out("Dashboard is not running.");
      return 0;
    }
    await ws.remove(pidPath);
    io.out("Dashboard stopped.");
    return 0;
  }
  if (cmd === "build") {
    const res = await ws.run(["bun", "run", "dashboard:build"]);
    if (res.stdout) io.out(res.stdout.trim());
    if (res.exitCode !== 0 && res.stderr) io.err(res.stderr.trim());
    return res.exitCode;
  }
  if (cmd === "start") {
    io.out("Run `bun dashboard/server.ts` to launch the live dashboard server.");
    return 0;
  }
  io.err(`Unknown command: ${cmd}`);
  return 1;
}
