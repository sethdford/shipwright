import type { WorkspaceStore } from "../../../shared/kernel/ports";

export interface MissionControlIO {
  out(line: string): void;
  err(line: string): void;
}

interface DaemonStateLite {
  active_jobs?: Array<{ issue?: number; title?: string; pid?: number; started_at?: string }>;
  completed?: unknown[];
  failed?: unknown[];
  queued?: unknown[];
}

const HELP_TEXT = [
  "shipwright mission-control — Unified fleet & pipeline command center",
  "",
  "USAGE: shipwright mission-control <command> [args]",
  "",
  "COMMANDS:",
  "  show                    Show mission control overview",
  "  help                    Show this help message",
].join("\n");

async function readDaemonState(ws: WorkspaceStore): Promise<DaemonStateLite> {
  const raw = await ws.readText(`${ws.home}/.shipwright/daemon-state.json`);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as DaemonStateLite;
  } catch {
    return {};
  }
}

async function handleShow(ws: WorkspaceStore, io: MissionControlIO): Promise<number> {
  const state = await readDaemonState(ws);
  const active = state.active_jobs ?? [];
  const completed = state.completed?.length ?? 0;
  const failed = state.failed?.length ?? 0;
  const queued = state.queued?.length ?? 0;
  io.out("═══ MISSION CONTROL ═══");
  io.out("Summary Statistics");
  io.out(
    `  Active: ${active.length}  Queued: ${queued}  Completed: ${completed}  Failed: ${failed}`,
  );
  io.out("Active Pipelines");
  if (active.length === 0) {
    io.out("  (none)");
  } else {
    for (const j of active) io.out(`  #${j.issue ?? "?"} ${j.title ?? ""} (pid ${j.pid ?? 0})`);
  }
  return 0;
}

export async function runMissionControl(
  args: readonly string[],
  ws: WorkspaceStore,
  io: MissionControlIO,
): Promise<number> {
  const cmd = args[0] ?? "show";
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (cmd === "show") return handleShow(ws, io);
  io.err(`Unknown command: ${cmd}`);
  return 1;
}
