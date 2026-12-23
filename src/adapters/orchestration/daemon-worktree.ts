import { existsSync } from "node:fs";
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
export function daemonWorktree(stateDir: string, issue: number | string): string {
  const name = `daemon-issue-${issue}`;
  const old = join(stateDir, "worktrees", name);
  return existsSync(old) ? old : join(daemonWorktreeRoot(stateDir), name);
}
