/** Use case for `shipwright upgrade`: points the installed command at a checkout. */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { PlatformIO } from "./platform-io";

type State = "current" | "missing" | "modified";

/** The command itself is a link into the checkout: a copy could not find the code beside it. */
const LAUNCHER = { src: "scripts/sw", destRel: ".local/bin/shipwright" };
/** Yours once it is there: a new version is only pointed out, never written over it. */
const TMUX_CONF = { src: "tmux/tmux.conf", destRel: ".tmux/tmux.conf" };

const HELP_TEXT = [
  "Shipwright Upgrade — Detect and apply updates from a Shipwright checkout",
  "",
  "USAGE",
  "  shipwright upgrade [--repo-path <dir>] [--apply]",
].join("\n");

function parseUpgradeArgs(
  args: readonly string[],
  envRepo?: string,
): { repoPath: string; apply: boolean; help: boolean } {
  let repoPath = envRepo || "";
  let apply = false;
  let help = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--help" || a === "-h" || a === "help") help = true;
    else if (a === "--apply") apply = true;
    else if (a === "--repo-path" && args[i + 1]) repoPath = args[++i] ?? "";
  }
  return { repoPath, apply, help };
}

/** The checkout, as an absolute path; null when the folder is not a Shipwright checkout. */
async function resolveRepoPath(ws: WorkspaceStore, explicit: string): Promise<string | null> {
  const from = explicit || ws.cwd;
  const r = await ws.run(["git", "-C", from, "rev-parse", "--show-toplevel"], { timeoutMs: 3_000 });
  const root = r.exitCode === 0 && r.stdout.trim() ? r.stdout.trim() : from;
  return (await ws.exists(`${root}/${LAUNCHER.src}`)) ? root : null;
}

async function syncLauncher(ws: WorkspaceStore, repo: string, apply: boolean): Promise<State> {
  const target = `${repo}/${LAUNCHER.src}`;
  const dest = `${ws.home}/${LAUNCHER.destRel}`;
  const link = await ws.run(["readlink", dest]);
  if (link.exitCode === 0 && link.stdout.trim() === target) return "current";
  const state = link.exitCode === 0 || (await ws.exists(dest)) ? "modified" : "missing";
  if (!apply) return state;
  await ws.run(["mkdir", "-p", dest.slice(0, dest.lastIndexOf("/"))]);
  if (link.exitCode !== 0 && state === "modified") {
    await ws.run(["cp", "-p", dest, `${dest}.pre-upgrade.bak`]);
  }
  const made = await ws.run(["ln", "-sfn", target, dest]);
  if (made.exitCode !== 0) throw new Error(`could not link ${dest}: ${made.stderr.trim()}`);
  return state;
}

async function syncTmuxConf(ws: WorkspaceStore, repo: string, apply: boolean): Promise<State> {
  const theirs = await ws.readText(`${repo}/${TMUX_CONF.src}`);
  const dest = `${ws.home}/${TMUX_CONF.destRel}`;
  const yours = await ws.readText(dest);
  if (theirs === null || yours === theirs) return "current";
  if (yours !== null) return "modified";
  if (apply) await ws.writeText(dest, theirs);
  return "missing";
}

const APPLIED: Readonly<Record<State, string>> = {
  current: "UP TO DATE",
  missing: "installed",
  modified: "updated",
};
const FOUND: Readonly<Record<State, string>> = {
  current: "UP TO DATE",
  missing: "MISSING",
  modified: "modified",
};

export async function runUpgrade(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PlatformIO,
): Promise<number> {
  const opts = parseUpgradeArgs(args, ws.env.SHIPWRIGHT_REPO_PATH);
  if (opts.help) {
    io.out(HELP_TEXT);
    return 0;
  }
  const repo = await resolveRepoPath(ws, opts.repoPath);
  if (!repo) {
    io.err(`Not a Shipwright checkout: ${opts.repoPath || ws.cwd}. Name one with --repo-path.`);
    return 1;
  }
  io.out(`Comparing the installed Shipwright with ${repo}`);
  let launcher: State;
  try {
    launcher = await syncLauncher(ws, repo, opts.apply);
  } catch (cause) {
    io.err(`Upgrade failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    return 1;
  }
  const tmux = await syncTmuxConf(ws, repo, opts.apply);
  const words = opts.apply ? APPLIED : FOUND;
  io.out(`  ${words[launcher]}  ~/${LAUNCHER.destRel}`);
  io.out(`  ${tmux === "modified" ? "yours, kept" : words[tmux]}  ~/${TMUX_CONF.destRel}`);
  if (!opts.apply && (launcher !== "current" || tmux === "missing")) {
    io.out("Run with --apply to install or update.");
  }
  return 0;
}
