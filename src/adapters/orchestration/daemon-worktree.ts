import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Where the daemon keeps the checkout of one issue: `shipwright-worktrees/` beside the state folder.
 * It is not inside `~/.shipwright`, because the project's own tests run there and some refuse a path
 * with a hidden folder in it (55 of Express's tests: a web server must not serve hidden files).
 */
export function daemonWorktreeRoot(stateDir: string): string {
  return join(dirname(stateDir), "shipwright-worktrees");
}

/** The checkout of an issue; one that an older version left in the state folder stays in use. */
export function daemonWorktree(stateDir: string, issue: number | string, repo = ""): string {
  const name = `daemon-issue-${issue}`;
  const old = join(stateDir, "worktrees", name);
  return !repo && existsSync(old) ? old : join(daemonWorktreeRoot(stateDir), repo, name);
}

const DAEMONS = "daemons";

/** Where a daemon says that it runs. One that works next to those of other repositories has its own. */
export const daemonRunDir = (stateDir: string, repo = ""): string =>
  repo ? join(stateDir, DAEMONS, repo) : stateDir;

/** What the pipeline of an issue prints. */
export const daemonIssueLog = (stateDir: string, issue: number | string, repo = ""): string =>
  join(stateDir, "logs", repo, `issue-${issue}.log`);

const isAlive = (pidFile: string): boolean => {
  try {
    return process.kill(Number.parseInt(readFileSync(pidFile, "utf8"), 10), 0);
  } catch {
    return false;
  }
};

/** The process file of the machine's daemon, or while it does not run, of one that does. */
export function daemonPidFile(stateDir: string): string {
  const main = join(stateDir, "daemon.pid");
  const root = join(stateDir, DAEMONS);
  if (isAlive(main) || !existsSync(root)) return main;
  const others = [...new Bun.Glob("**/daemon.pid").scanSync({ cwd: root, absolute: true })];
  return others.find(isAlive) ?? main;
}
