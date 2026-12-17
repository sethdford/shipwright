/** Pure domain logic and table renderer for `shipwright ps`. */

export type AgentProcessStatus = "running" | "idle" | "dead";

export interface PsPane {
  readonly windowName: string;
  readonly paneTitle: string;
  readonly panePid: string;
  readonly command: string;
  readonly active: boolean;
  readonly idleSeconds: number;
  readonly dead: boolean;
  readonly paneId: string;
}

export interface PsAgentRow {
  readonly windowName: string;
  readonly agentName: string;
  readonly pid: string;
  readonly command: string;
  readonly status: AgentProcessStatus;
  readonly idleSeconds: number;
  readonly idleFormatted: string;
  readonly paneId: string;
  readonly active: boolean;
}

export interface PsWindowGroup {
  readonly windowName: string;
  readonly agents: readonly PsAgentRow[];
}

export interface PsSummary {
  readonly running: number;
  readonly idle: number;
  readonly dead: number;
  readonly total: number;
}

export interface PsSnapshot {
  readonly groups: readonly PsWindowGroup[];
  readonly summary: PsSummary;
}

export type PsParsedArgs =
  | { readonly ok: true; readonly mode: "table" | "json" | "help" }
  | { readonly ok: false; readonly error: string };

export const TMUX_PS_FORMAT =
  "#{window_name}|#{pane_title}|#{pane_pid}|#{pane_current_command}|#{pane_active}|#{pane_idle}|#{pane_dead}|#{pane_id}";

const IDLE_THRESHOLD_SEC = 300;
const SHELL_COMMANDS = new Set(["bash", "zsh", "fish", "sh"]);

const CYAN = "\x1b[36m";
const PURPLE = "\x1b[35m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const RED = "\x1b[31m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

export function parsePsArgs(argv: readonly string[]): PsParsedArgs {
  let json = false;
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h" || arg === "help") {
      return { ok: true, mode: "help" };
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    return { ok: false, error: `Unknown option: ${arg}` };
  }
  return { ok: true, mode: json ? "json" : "table" };
}

export function formatIdle(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  if (safe < 60) return `${safe}s`;
  if (safe < 3600) return `${Math.floor(safe / 60)}m ${safe % 60}s`;
  return `${Math.floor(safe / 3600)}h ${Math.floor((safe % 3600) / 60)}m`;
}

export function classifyProcessStatus(
  cmd: string,
  idleSeconds: number,
  isDead: boolean,
): AgentProcessStatus {
  if (isDead) return "dead";
  if (SHELL_COMMANDS.has(cmd)) return "idle";
  return idleSeconds > IDLE_THRESHOLD_SEC ? "idle" : "running";
}

export function isClaudeWindowName(windowName: string): boolean {
  return /^claude/i.test(windowName);
}

export function parseTmuxPaneLines(raw: string): readonly PsPane[] {
  const out: PsPane[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("|");
    if (parts.length < 8) continue;
    const windowName = parts[0] ?? "";
    if (!windowName) continue;
    const idleParsed = Number.parseInt(parts[5] ?? "0", 10);
    out.push({
      windowName,
      paneTitle: parts[1] ?? "",
      panePid: parts[2] ?? "",
      command: parts[3] ?? "",
      active: parts[4] === "1",
      idleSeconds: Number.isFinite(idleParsed) && idleParsed >= 0 ? idleParsed : 0,
      dead: parts[6] === "1",
      paneId: parts[7] ?? "",
    });
  }
  return out;
}

export function buildPsSnapshot(panes: readonly PsPane[]): PsSnapshot {
  const matching = panes
    .filter((p) => isClaudeWindowName(p.windowName))
    .sort(
      (a, b) => a.windowName.localeCompare(b.windowName) || a.paneTitle.localeCompare(b.paneTitle),
    );

  const byWindow = new Map<string, PsAgentRow[]>();
  let running = 0;
  let idle = 0;
  let dead = 0;

  for (const p of matching) {
    const status = classifyProcessStatus(p.command, p.idleSeconds, p.dead);
    if (status === "running") running += 1;
    else if (status === "idle") idle += 1;
    else dead += 1;

    const row: PsAgentRow = {
      windowName: p.windowName,
      agentName: p.paneTitle || p.command,
      pid: p.panePid,
      command: p.command,
      status,
      idleSeconds: p.idleSeconds,
      idleFormatted: formatIdle(p.idleSeconds),
      paneId: p.paneId,
      active: p.active,
    };
    const bucket = byWindow.get(p.windowName);
    if (bucket) bucket.push(row);
    else byWindow.set(p.windowName, [row]);
  }

  const groups: PsWindowGroup[] = [];
  for (const [windowName, agents] of byWindow) groups.push({ windowName, agents });
  return { groups, summary: { running, idle, dead, total: matching.length } };
}

function formatDateHeader(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function formatStatusBadge(status: AgentProcessStatus): string {
  if (status === "running") return `${GREEN}${BOLD}running${RESET}`;
  if (status === "idle") return `${YELLOW}idle${RESET}`;
  return `${RED}${BOLD}dead${RESET}`;
}

function padRight(value: string, width: number): string {
  return value.length >= width ? value : value + " ".repeat(width - value.length);
}

function renderGroupLines(group: PsWindowGroup): string[] {
  const lines = [
    `${PURPLE}${BOLD}  ${group.windowName}${RESET}`,
    `${DIM}  ──────────────────────────────────────────${RESET}`,
    `  ${DIM}${padRight("AGENT", 20)} ${padRight("PID", 8)} ${padRight("STATUS", 10)} ${padRight("IDLE", 10)} PANE${RESET}`,
  ];
  for (const agent of group.agents) {
    const marker = agent.active ? ` ${CYAN}●${RESET}` : "";
    lines.push(
      `  ${padRight(agent.agentName, 20)} ${padRight(agent.pid, 8)} ${formatStatusBadge(agent.status)}     ${padRight(agent.idleFormatted, 10)} ${agent.paneId}${marker}`,
    );
  }
  return lines;
}

export function renderPsTable(snapshot: PsSnapshot, now: Date): string {
  const lines = [
    "",
    `${CYAN}${BOLD}  Shipwright — Process Status${RESET}`,
    `${DIM}  ${formatDateHeader(now)}${RESET}`,
    `${DIM}  ══════════════════════════════════════════${RESET}`,
    "",
  ];

  if (snapshot.groups.length === 0) {
    lines.push(`  ${DIM}No Claude team windows found.${RESET}`);
    lines.push(`  ${DIM}Start one with: ${CYAN}shipwright session <name>${RESET}`);
  } else {
    snapshot.groups.forEach((group, idx) => {
      if (idx > 0) lines.push("");
      lines.push(...renderGroupLines(group));
    });
  }

  lines.push("", `${DIM}  ──────────────────────────────────────────${RESET}`);
  const { running, idle, dead, total } = snapshot.summary;
  if (total > 0) {
    lines.push(
      `  ${GREEN}${running} running${RESET}  ${YELLOW}${idle} idle${RESET}  ${RED}${dead} dead${RESET}  ${DIM}(${total} total)${RESET}`,
    );
  } else {
    lines.push(`  ${DIM}No active agents.${RESET}`);
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function renderPsHelp(): string {
  return `Usage: shipwright ps [--json] [--help]

Display running Claude agent processes across claude-* tmux windows with PID,
status (running/idle/dead), idle duration, and stable pane IDs.

Options:
  --json    Output structured JSON snapshot
  --help    Show this help message
`;
}
