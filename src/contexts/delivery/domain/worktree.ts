/** Pure domain logic for `shipwright worktree` (multi-agent git worktree isolation). */

export interface WorktreeEntry {
  readonly name: string;
  readonly branch: string;
  readonly ahead: number | null;
  readonly behind: number | null;
  readonly dirty?: boolean;
}

export type WorktreeAction =
  | { readonly kind: "help" }
  | { readonly kind: "create"; readonly name: string; readonly branch?: string }
  | { readonly kind: "list" }
  | { readonly kind: "sync"; readonly name: string }
  | { readonly kind: "sync-all" }
  | { readonly kind: "merge"; readonly name: string }
  | { readonly kind: "merge-all" }
  | { readonly kind: "remove"; readonly name: string }
  | { readonly kind: "cleanup" }
  | { readonly kind: "status" };

export type ParseWorktreeResult =
  | { readonly ok: true; readonly action: WorktreeAction }
  | { readonly ok: false; readonly error: string; readonly hint?: string };

export function defaultWorktreeBranch(name: string): string {
  return `loop/${name}`;
}

/** Validates that a candidate path stays strictly beneath the repo's `.worktrees/` directory. */
export function isSafeWorktreePath(worktreeDir: string, targetPath: string): boolean {
  const base = worktreeDir.endsWith("/") ? worktreeDir : `${worktreeDir}/`;
  if (!targetPath.startsWith(base)) return false;
  const rel = targetPath.slice(base.length);
  return rel.length > 0 && !rel.includes("..") && !rel.startsWith("/");
}

/** True when `name`, with its `.` and `..` resolved, ends up outside `worktreeDir`. */
export function leavesWorktreeDir(worktreeDir: string, name: string): boolean {
  const inside = `${resolveDots(worktreeDir)}/`;
  const joined = `${worktreeDir}/${name}`;
  return !`${resolveDots(joined)}/`.startsWith(inside);
}

function resolveDots(path: string): string {
  const kept: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") kept.pop();
    else if (part !== "" && part !== ".") kept.push(part);
  }
  return kept.join("/");
}

function parseCreateArgs(rest: readonly string[]): ParseWorktreeResult {
  const name = rest[0];
  if (!name) {
    return { ok: false, error: "Usage: shipwright worktree create <name> [--branch <branch>]" };
  }
  let branch: string | undefined;
  for (let i = 1; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--branch") {
      const value = rest[i + 1];
      if (value === undefined) return { ok: false, error: "--branch requires a value" };
      branch = value;
      i++;
    } else {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
  }
  return { ok: true, action: { kind: "create", name, branch } };
}

function parseNamedArg(
  kind: "sync" | "merge" | "remove",
  rest: readonly string[],
): ParseWorktreeResult {
  const name = rest[0];
  if (!name) return { ok: false, error: `Usage: shipwright worktree ${kind} <name>` };
  return { ok: true, action: { kind, name } };
}

export function parseWorktreeArgs(args: readonly string[]): ParseWorktreeResult {
  const [cmd = "help", ...rest] = args;
  switch (cmd) {
    case "help":
    case "--help":
    case "-h":
      return { ok: true, action: { kind: "help" } };
    case "create":
      return parseCreateArgs(rest);
    case "list":
      return { ok: true, action: { kind: "list" } };
    case "sync":
      return parseNamedArg("sync", rest);
    case "sync-all":
      return { ok: true, action: { kind: "sync-all" } };
    case "merge":
      return parseNamedArg("merge", rest);
    case "merge-all":
      return { ok: true, action: { kind: "merge-all" } };
    case "remove":
      return parseNamedArg("remove", rest);
    case "cleanup":
      return { ok: true, action: { kind: "cleanup" } };
    case "status":
      return { ok: true, action: { kind: "status" } };
    default:
      return {
        ok: false,
        error: `Unknown command: ${cmd}`,
        hint: "  Run 'shipwright worktree help' for usage.",
      };
  }
}

export function formatAheadBehind(ahead: number | null, behind: number | null): string {
  if (ahead === null || behind === null) return "?";
  if (ahead > 0 && behind > 0) return `${ahead} ahead, ${behind} behind`;
  if (ahead > 0) return `${ahead} ahead`;
  if (behind > 0) return `${behind} behind`;
  return "up to date";
}

export function renderWorktreeList(entries: readonly WorktreeEntry[]): string {
  if (entries.length === 0) return "  No worktrees found.";
  const divider = "───────────────────────────────────────────────────────────────";
  const rows = entries.map((e) => {
    const status = formatAheadBehind(e.ahead, e.behind);
    return `  ${e.name.padEnd(16)} ${e.branch.padEnd(22)} ${status}  .worktrees/${e.name}/`;
  });
  return ["", "AGENT WORKTREES", divider, ...rows, ""].join("\n");
}

export function renderWorktreeStatus(
  mainBranch: string,
  entries: readonly WorktreeEntry[],
): string {
  if (entries.length === 0) return "  No worktrees found.";
  const divider = "───────────────────────────────────────────────────────────────";
  const rows = entries.map((e) => {
    const a = e.ahead === null ? "?" : String(e.ahead);
    const b = e.behind === null ? "?" : String(e.behind);
    const dirty = e.dirty ? " (dirty)" : "";
    return `  ${e.name.padEnd(16)} ${e.branch.padEnd(22)} ${a} ahead, ${b} behind${dirty}`;
  });
  return ["", `WORKTREE STATUS  (relative to ${mainBranch})`, divider, ...rows, ""].join("\n");
}
