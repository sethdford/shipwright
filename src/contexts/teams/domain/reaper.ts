/** Pure F1 domain logic for `shipwright reaper` (automatic tmux pane cleanup). */
import { lookUp } from "../../../shared/kernel/flags";

export interface ReaperOptions {
  readonly watch: boolean;
  readonly dryRun: boolean;
  readonly verbose: boolean;
  readonly interval: number;
  readonly gracePeriod: number;
  readonly logFile: string;
}

export type ReaperParseResult =
  | { readonly kind: "help" }
  | { readonly kind: "run"; readonly options: ReaperOptions }
  | { readonly kind: "error"; readonly message: string };

export interface TmuxPaneRow {
  readonly windowName: string;
  readonly paneTitle: string;
  readonly panePid: string;
  readonly currentCommand: string;
  readonly paneActive: string;
  readonly paneIdle: number;
  readonly paneDead: boolean;
  readonly paneId: string;
}

export interface TmuxWindowRow {
  readonly target: string;
  readonly name: string;
  readonly paneCount: number;
}

export interface ReapDecision {
  readonly reap: boolean;
  readonly reason: string;
}

export const DEFAULT_REAPER_INTERVAL = 5;
export const DEFAULT_REAPER_GRACE = 15;

const AGENT_COMMANDS = new Set(["claude", "node", "npm", "npx", "python", "python3"]);
const SHELL_COMMANDS = new Set(["bash", "zsh", "fish", "sh"]);

function parsePositiveInt(raw: string | undefined, flag: string): number | string {
  if (!raw) return `${flag} requires a value`;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return `Invalid value for ${flag}: ${raw}`;
  return n;
}

type Draft = { -readonly [K in keyof ReaperOptions]: ReaperOptions[K] };

const REAPER_SWITCHES: Readonly<Record<string, "watch" | "dryRun" | "verbose">> = {
  "--watch": "watch",
  "-w": "watch",
  "--dry-run": "dryRun",
  "-n": "dryRun",
  "--verbose": "verbose",
  "-v": "verbose",
};

/** Sets an option from the next word. Answers with what is wrong, or null. */
function applyReaperOption(arg: string, value: string | undefined, o: Draft): string | null {
  if (arg === "--log-file") {
    if (!value) return "--log-file requires a path";
    o.logFile = value;
    return null;
  }
  if (arg !== "--interval" && arg !== "--grace-period") return `Unknown option: ${arg}`;
  const parsed = parsePositiveInt(value, arg);
  if (typeof parsed === "string") return parsed;
  o[arg === "--interval" ? "interval" : "gracePeriod"] = parsed;
  return null;
}

export function parseReaperArgs(argv: readonly string[]): ReaperParseResult {
  const options: Draft = {
    watch: false,
    dryRun: false,
    verbose: false,
    interval: DEFAULT_REAPER_INTERVAL,
    gracePeriod: DEFAULT_REAPER_GRACE,
    logFile: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") return { kind: "help" };
    const toggle = lookUp(REAPER_SWITCHES, arg);
    if (toggle) {
      options[toggle] = true;
      continue;
    }
    const message = applyReaperOption(arg, argv[++i], options);
    if (message) return { kind: "error", message };
  }
  return { kind: "run", options };
}

export function isClaudeWindow(windowName: string): boolean {
  return /^claude/i.test(windowName);
}

export function shouldReapPane(pane: TmuxPaneRow, gracePeriodSec: number): ReapDecision {
  if (pane.paneDead) return { reap: true, reason: "zombie (pane_dead=1)" };
  if (AGENT_COMMANDS.has(pane.currentCommand)) {
    return { reap: false, reason: `agent running (${pane.currentCommand})` };
  }
  if (!pane.paneTitle) {
    return { reap: false, reason: "no pane title (not initialized)" };
  }
  if (SHELL_COMMANDS.has(pane.currentCommand)) {
    if (pane.paneIdle < gracePeriodSec) {
      return { reap: false, reason: `idle ${pane.paneIdle}s < grace ${gracePeriodSec}s` };
    }
    return {
      reap: true,
      reason: `idle shell (${pane.currentCommand}, ${pane.paneIdle}s > ${gracePeriodSec}s grace)`,
    };
  }
  if (pane.paneIdle < gracePeriodSec) {
    return {
      reap: false,
      reason: `unknown cmd (${pane.currentCommand}), idle ${pane.paneIdle}s < grace ${gracePeriodSec}s`,
    };
  }
  return { reap: true, reason: `idle process (${pane.currentCommand}, ${pane.paneIdle}s)` };
}

export function parseTmuxPaneLines(stdout: string): TmuxPaneRow[] {
  const rows: TmuxPaneRow[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("|");
    if (parts.length < 8) continue;
    const [windowName, paneTitle, panePid, currentCommand, paneActive, idleStr, deadStr, paneId] =
      parts;
    if (!windowName) continue;
    rows.push({
      windowName,
      paneTitle: paneTitle ?? "",
      panePid: panePid ?? "",
      currentCommand: currentCommand ?? "",
      paneActive: paneActive ?? "0",
      paneIdle: Number.parseInt(idleStr ?? "0", 10) || 0,
      paneDead: deadStr === "1",
      paneId: paneId ?? "",
    });
  }
  return rows.sort(
    (a, b) => a.windowName.localeCompare(b.windowName) || a.paneTitle.localeCompare(b.paneTitle),
  );
}

export function parseTmuxWindowLines(stdout: string): TmuxWindowRow[] {
  const rows: TmuxWindowRow[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) continue;
    const [target, name, countStr] = parts;
    if (!target || !name) continue;
    rows.push({ target, name, paneCount: Number.parseInt(countStr ?? "0", 10) || 0 });
  }
  return rows;
}

export function findOrphanedTeams(
  teamNames: readonly string[],
  windowNames: readonly string[],
): string[] {
  return teamNames.filter((team) => {
    const prefix = `claude-${team}`.toLowerCase();
    return !windowNames.some((w) => w.toLowerCase().startsWith(prefix));
  });
}

export function formatIdleDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

export function renderReaperHelp(
  interval = DEFAULT_REAPER_INTERVAL,
  gracePeriod = DEFAULT_REAPER_GRACE,
): string {
  return [
    "shipwright reaper — Automatic pane cleanup when agents exit",
    "",
    "USAGE",
    "  shipwright reaper                     # One-shot: scan, reap, exit",
    "  shipwright reaper --watch             # Continuous loop (5s interval)",
    "  shipwright reaper --dry-run           # Preview what would be reaped",
    "  shipwright reaper --dry-run --verbose # Show all panes and their status",
    "",
    "OPTIONS",
    "  --watch              Run continuously instead of one-shot",
    "  --dry-run            Show what would be reaped without doing it",
    "  --verbose            Show details for every pane scanned",
    `  --interval <sec>     Seconds between watch scans (default: ${interval})`,
    `  --grace-period <sec> Idle seconds before reaping (default: ${gracePeriod})`,
    "  --log-file <path>    Append reaper activity to a log file",
    "  --help, -h           Show this help",
    "",
    "DETECTION ALGORITHM",
    "  1. pane_dead == 1              → REAP (zombie pane)",
    "  2. command ∉ (bash,zsh,fish,sh) → SKIP (agent still running)",
    "  3. pane_title is empty          → SKIP (not initialized)",
    "  4. pane_idle < grace_period      → SKIP (may be starting)",
    "  5. All checks passed             → REAP (agent exited)",
    "",
    "EXAMPLES",
    "  shipwright reaper --watch --interval 10 --grace-period 30",
    "  shipwright reaper --watch --log-file ~/.sw-reaper.log &",
  ].join("\n");
}
