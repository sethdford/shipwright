/** `shipwright session`: a tmux window in which Claude leads a team of agents. */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  isSessionWord,
  leadPrompt,
  parseTemplate,
  type SessionPlan,
  suggestTemplate,
  type TeamTemplate,
} from "../domain/session-plan";
import type { TeamsIO } from "./recruit";

const HELP_TEXT = [
  "shipwright session — Start Claude as the lead of an agent team, in a new tmux window",
  "",
  "USAGE",
  "  shipwright session [name] [--template <name>] [--goal <text>] [--no-launch] [--dry-run]",
  "",
  "OPTIONS",
  "  -t, --template <name>  The team (tmux/templates, or your own in ~/.shipwright/templates)",
  "  -g, --goal <text>      What the team should do. Without a template, one that fits is chosen",
  "  --no-launch            Only open the window; you start Claude yourself",
  "  --dry-run              Show the instructions for the lead, and change nothing",
].join("\n");

interface SessionArgs {
  name: string;
  template: string;
  goal: string;
  noLaunch: boolean;
  dryRun: boolean;
  help: boolean;
  problem: string | null;
}

function parseSessionArgs(args: readonly string[]): SessionArgs {
  const out: SessionArgs = {
    ...{ name: "", template: "", goal: "", problem: null },
    ...{ noLaunch: false, dryRun: false, help: false },
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--help" || a === "-h" || a === "help") out.help = true;
    else if (a === "--no-launch") out.noLaunch = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if ((a === "--template" || a === "-t") && args[i + 1]) out.template = args[++i] ?? "";
    else if ((a === "--goal" || a === "-g") && args[i + 1]) out.goal = args[++i] ?? "";
    else if (a.startsWith("-")) out.problem ??= `Unknown option: ${a}`;
    else if (out.name) out.problem ??= `Unexpected argument: ${a}`;
    else out.name = a;
  }
  out.template = out.template.replace(/\.json$/, "");
  for (const word of [out.name, out.template]) {
    if (word && !isSessionWord(word)) {
      out.problem ??= `'${word}' is not a name: use letters, digits, - and _`;
    }
  }
  return out;
}

const templateDirs = (ws: WorkspaceStore): readonly string[] => [
  `${ws.home}/.shipwright/templates`,
  `${ws.cwd}/tmux/templates`,
  ...(ws.packageRoot ? [`${ws.packageRoot}/tmux/templates`] : []),
];

async function readTemplate(
  ws: WorkspaceStore,
  dir: string,
  name: string,
): Promise<TeamTemplate | null> {
  const raw = await ws.readText(`${dir}/${name}.json`);
  return raw === null ? null : parseTemplate(name, raw);
}

/** Every template by name; one of the person's own replaces one that comes with Shipwright. */
async function allTemplates(ws: WorkspaceStore): Promise<readonly TeamTemplate[]> {
  const found = new Map<string, TeamTemplate>();
  for (const dir of templateDirs(ws)) {
    for (const file of await ws.listDir(dir)) {
      const name = file.replace(/\.json$/, "");
      if (name === file || found.has(name)) continue;
      const template = await readTemplate(ws, dir, name);
      if (template) found.set(name, template);
    }
  }
  return [...found.values()];
}

async function readLessons(ws: WorkspaceStore): Promise<string> {
  if (!ws.packageRoot) return "";
  const sw = `${ws.packageRoot}/scripts/sw`;
  const r = await ws.run([sw, "memory", "inject", "build"], { cwd: ws.cwd, timeoutMs: 10_000 });
  return r.exitCode === 0 ? r.stdout.trim() : "";
}

/** The program and arguments of the window. No shell reads them, so a goal stays one argument. */
function windowProgram(ws: WorkspaceStore, prompt: string): readonly string[] {
  // agent-exec.sh takes GitHub credentials away and applies the permission policy (F9).
  const launcher = `${ws.packageRoot ?? ws.cwd}/scripts/lib/agent-exec.sh`;
  return [launcher, "claude", ...(prompt ? [prompt] : [])];
}

const tmux = (ws: WorkspaceStore, ...args: string[]) =>
  ws.run(["tmux", ...args], { timeoutMs: 5_000 });

async function openWindow(
  ws: WorkspaceStore,
  name: string,
  dir: string,
  program: readonly string[],
): Promise<string | null> {
  const path = ws.env.PATH ? ["-e", `PATH=${ws.env.PATH}`] : [];
  const where = ["-P", "-F", "#{window_id}", "-n", name, "-c", dir];
  const made = await tmux(ws, "new-window", ...where, ...path, ...program);
  if (made.exitCode !== 0) return made.stderr.trim() || "tmux made no window";
  const id = made.stdout.trim();
  // When Claude ends, its last words stay readable.
  if (program.length > 0) await tmux(ws, "set-option", "-w", "-t", id, "remain-on-exit", "on");
  await tmux(ws, "select-pane", "-t", id, "-P", "bg=#1a1a2e,fg=#e4e4e7");
  return null;
}

function printTeam(io: TeamsIO, { team, goal, template }: SessionPlan): void {
  io.out(`Team: ${team}`);
  if (template) {
    io.out(`Template: ${template.name} | Agents: ${template.agents.length}`);
    io.out(`Members: ${template.agents.map((a) => a.name).join(", ")}`);
  }
  if (goal) io.out(`Goal: ${goal}`);
}

async function launch(
  ws: WorkspaceStore,
  io: TeamsIO,
  plan: SessionPlan,
  noLaunch: boolean,
): Promise<number> {
  const window = `claude-${plan.team}`;
  const open = await tmux(ws, "list-windows", "-F", "#W");
  if (open.exitCode !== 0) {
    io.err(`tmux did not answer: ${open.stderr.trim() || "is a session running?"}`);
    return 1;
  }
  if (open.stdout.split("\n").includes(window)) {
    io.err(`Window '${window}' already exists`);
    return 1;
  }
  const program = noLaunch ? [] : windowProgram(ws, leadPrompt(plan));
  const problem = await openWindow(ws, window, plan.dir, program);
  if (problem) {
    io.err(`No window for the team: ${problem}`);
    return 1;
  }
  printTeam(io, plan);
  io.out(
    noLaunch
      ? `Window '${window}' is open. Start Claude in it yourself.`
      : `Claude is starting in window '${window}'.`,
  );
  return 0;
}

async function chooseTemplate(
  ws: WorkspaceStore,
  io: TeamsIO,
  opts: SessionArgs,
): Promise<TeamTemplate | null | undefined> {
  if (!opts.template && !opts.goal) return null;
  const templates = await allTemplates(ws);
  if (!opts.template) {
    const fits = suggestTemplate(opts.goal, templates);
    if (fits) io.out(`Auto-suggesting template: ${fits.name}`);
    return fits;
  }
  const named = templates.find((t) => t.name === opts.template);
  if (!named) {
    io.err(`Template '${opts.template}' not found`);
    io.err(`There are: ${templates.map((t) => t.name).join(", ") || "none"}`);
  }
  return named;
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
  if (opts.problem) {
    io.err(opts.problem);
    return 1;
  }
  const template = await chooseTemplate(ws, io, opts);
  if (template === undefined) return 1;
  const team = opts.name || `team-${Math.floor(Date.now() / 1000)}`;
  const memory = template || opts.goal ? await readLessons(ws) : "";
  const plan: SessionPlan = { team, goal: opts.goal, template, dir: ws.cwd, memory };
  if (!opts.dryRun) return launch(ws, io, plan, opts.noLaunch);
  printTeam(io, plan);
  io.out(`\n${leadPrompt(plan) || "Claude would start without instructions."}`);
  return 0;
}
