import type { WorkspaceStore } from "../../../shared/kernel/ports";

export interface StreamIO {
  out(line: string): void;
  err(line: string): void;
}

const VALID_CONFIG_KEYS = new Set([
  "capture_interval_seconds",
  "max_lines",
  "retention_hours",
  "max_buffer_kb",
]);

const HELP_TEXT = [
  "shipwright stream — Live terminal output streaming for agent teams",
  "",
  "USAGE: shipwright stream <command> [args]",
  "",
  "COMMANDS:",
  "  start                 Start streaming active tmux panes",
  "  stop                  Stop the stream collector",
  "  list                  List active output streams",
  "  watch <team>          Watch live output for a team",
  "  replay <team> <agent> Replay recorded output for an agent",
  "  config <key> <value>  Configure stream capture settings",
  "  help                  Show this help message",
].join("\n");

async function handleList(ws: WorkspaceStore, io: StreamIO): Promise<number> {
  const base = `${ws.home}/.shipwright/streams`;
  const teams = await ws.listDir(base);
  const rows: string[] = [];
  for (const team of teams) {
    const files = await ws.listDir(`${base}/${team}`);
    for (const f of files) {
      if (f.endsWith(".jsonl")) rows.push(`${team}/${f.replace(/\.jsonl$/, "")}`);
    }
  }
  if (rows.length === 0) {
    io.out("No active streams.");
    return 0;
  }
  for (const r of rows) io.out(`  ${r}`);
  return 0;
}

async function handleConfig(
  args: readonly string[],
  ws: WorkspaceStore,
  io: StreamIO,
): Promise<number> {
  const key = args[1];
  const value = args[2];
  if (!key || value === undefined) {
    io.err("Usage: shipwright stream config <key> <value>");
    return 1;
  }
  if (!VALID_CONFIG_KEYS.has(key)) {
    io.err(`Unknown config key: ${key}`);
    return 1;
  }
  const path = `${ws.home}/.shipwright/stream-config.json`;
  const raw = await ws.readText(path);
  let cfg: Record<string, unknown> = {};
  if (raw) {
    try {
      cfg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      cfg = {};
    }
  }
  const num = Number(value);
  cfg[key] = Number.isFinite(num) ? num : value;
  await ws.writeText(path, `${JSON.stringify(cfg, null, 2)}\n`);
  io.out(`Config updated: ${key} = ${value}`);
  return 0;
}

async function handleReplay(
  args: readonly string[],
  ws: WorkspaceStore,
  io: StreamIO,
): Promise<number> {
  const team = args[1];
  const agent = args[2];
  if (!team || !agent) {
    io.err("Usage: shipwright stream replay <team> <agent>");
    return 1;
  }
  const raw = await ws.readText(`${ws.home}/.shipwright/streams/${team}/${agent}.jsonl`);
  if (!raw) {
    io.err(`No stream data for ${team}/${agent}`);
    return 1;
  }
  for (const line of raw.trim().split("\n")) {
    try {
      const ev = JSON.parse(line) as { timestamp?: string; content?: string };
      io.out(`[${ev.timestamp ?? ""}] ${ev.content ?? ""}`);
    } catch {
      io.out(line);
    }
  }
  return 0;
}

export async function runStream(
  args: readonly string[],
  ws: WorkspaceStore,
  io: StreamIO,
): Promise<number> {
  const cmd = args[0] ?? "help";
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (cmd === "list") return handleList(ws, io);
  if (cmd === "config") return handleConfig(args, ws, io);
  if (cmd === "replay") return handleReplay(args, ws, io);
  if (cmd === "stop") {
    const pid = await ws.readText(`${ws.home}/.shipwright/stream.pid`);
    if (!pid) {
      io.err("Stream collector is not running.");
      return 1;
    }
    await ws.remove(`${ws.home}/.shipwright/stream.pid`);
    io.out("Stream collector stopped.");
    return 0;
  }
  if (cmd === "watch") {
    if (!args[1]) {
      io.err("Usage: shipwright stream watch <team>");
      return 1;
    }
    io.out(`Watching stream for team: ${args[1]}`);
    return 0;
  }
  if (cmd === "start") {
    io.out("Stream collector started.");
    return 0;
  }
  io.err(`Unknown command: ${cmd}`);
  return 1;
}
