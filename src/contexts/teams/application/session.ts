/**
 * Port of `scripts/sw-session.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { TeamsIO } from "./recruit";

const HELP_TEXT = [
  "Shipwright Session — Launch & manage tmux Claude Code agent team sessions",
  "",
  "Usage:",
  "  shipwright session [name] [--template <name>] [--goal <text>] [--no-launch] [--dry-run]",
].join("\n");

interface SessionArgs {
  name: string;
  template: string;
  goal: string;
  noLaunch: boolean;
  dryRun: boolean;
  help: boolean;
  unknown: string | null;
}

function parseSessionArgs(args: readonly string[]): SessionArgs {
  const out: SessionArgs = {
    name: "",
    template: "",
    goal: "",
    noLaunch: false,
    dryRun: false,
    help: false,
    unknown: null,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--help" || a === "-h" || a === "help") out.help = true;
    else if (a === "--no-launch") out.noLaunch = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if ((a === "--template" || a === "-t") && args[i + 1]) out.template = args[++i] ?? "";
    else if ((a === "--goal" || a === "-g") && args[i + 1]) out.goal = args[++i] ?? "";
    else if (a.startsWith("-")) out.unknown = a;
    else if (!out.name) out.name = a;
  }
  return out;
}

function suggestTemplateFromGoal(goal: string): string | null {
  const g = goal.toLowerCase();
  if (g.includes("bug") || g.includes("fix")) return "bug-fix";
  if (g.includes("security") || g.includes("audit")) return "security-audit";
  if (g.includes("refactor")) return "refactor";
  return null;
}

async function loadTemplateAgents(ws: WorkspaceStore, name: string): Promise<string[] | null> {
  const candidates = [
    `${ws.home}/.shipwright/templates/${name}.json`,
    `${ws.cwd}/tmux/templates/${name}.json`,
  ];
  for (const path of candidates) {
    const raw = await ws.readText(path);
    if (!raw) continue;
    try {
      type AgentSpec = { name?: string; title?: string; role?: string };
      const parsed = JSON.parse(raw) as { agents?: AgentSpec[]; panes?: AgentSpec[] };
      const list = parsed.agents ?? parsed.panes ?? [];
      return list.map((a, idx) => a.name ?? a.title ?? a.role ?? `agent-${idx + 1}`);
    } catch {
      return [];
    }
  }
  return null;
}

async function createTmuxWindow(
  ws: WorkspaceStore,
  windowName: string,
  io: TeamsIO,
): Promise<number> {
  const existing = await ws.run(["tmux", "list-windows", "-F", "#W"], { timeoutMs: 2_000 });
  if (existing.exitCode === 0 && existing.stdout.split("\n").includes(windowName)) {
    io.err(`Window '${windowName}' already exists`);
    return 1;
  }
  const created = await ws.run(["tmux", "new-window", "-n", windowName], { timeoutMs: 3_000 });
  if (created.exitCode === 0) {
    await ws.run(["tmux", "select-pane", "-t", windowName, "-P", "bg=#1a1a2e"], {
      timeoutMs: 2_000,
    });
  }
  return 0;
}

async function readMemoryInjection(ws: WorkspaceStore): Promise<string> {
  const candidates = [
    ...(ws.env.TMPDIR ? [`${ws.env.TMPDIR}/scripts/sw-memory.sh`] : []),
    `${ws.cwd}/scripts/sw-memory.sh`,
    `${ws.cwd}/../scripts/sw-memory.sh`,
  ];
  for (const script of candidates) {
    if (await ws.exists(script)) {
      const r = await ws.run(["bash", script, "inject", "build"], { timeoutMs: 3_000 });
      if (r.exitCode === 0 && r.stdout.trim()) return r.stdout.trim();
    }
  }
  return "";
}

async function printSessionSummary(
  ws: WorkspaceStore,
  io: TeamsIO,
  teamName: string,
  template: string,
  agents: readonly string[],
  opts: SessionArgs,
): Promise<void> {
  io.out(`Team: ${teamName} (team setup)`);
  if (template) io.out(`Template: ${template} | Agents: ${agents.length}`);
  if (agents.length > 0) io.out(`Members: ${agents.join(", ")}`);
  if (opts.goal) io.out(`Goal: ${opts.goal}`);
  const memory = await readMemoryInjection(ws);
  io.out(
    memory
      ? `Historical context:\n${memory}\nRead CLAUDE.md before editing.`
      : "Historical context: memory injection enabled; read CLAUDE.md before editing.",
  );
  if (opts.noLaunch || (!template && !opts.goal)) {
    io.out("Launch Claude manually inside the tmux window.");
  }
}

export async function runSession(
  args: readonly string[],
  ws: WorkspaceStore,
  io: TeamsIO,
): Promise<number> {
  const opts = parseSessionArgs(args);
  if (opts.help) {
    io.out(HELP_TEXT);
    return 0;
  }
  if (opts.unknown) {
    io.err(`Unknown option: ${opts.unknown}`);
    return 1;
  }
  const teamName = opts.name || `team-${Math.floor(Date.now() / 1000)}`;
  let template = opts.template;
  if (!template && opts.goal) {
    const suggested = suggestTemplateFromGoal(opts.goal);
    if (suggested) {
      io.out(`Auto-suggesting template: ${suggested}`);
      template = suggested;
    }
  }
  const agents = template ? await loadTemplateAgents(ws, template) : [];
  if (template && agents === null) {
    io.err(`Template '${template}' not found`);
    return 1;
  }
  if (!opts.dryRun) {
    const rc = await createTmuxWindow(ws, `claude-${teamName}`, io);
    if (rc !== 0) return rc;
  }
  await printSessionSummary(ws, io, teamName, template, agents ?? [], opts);
  return 0;
}
