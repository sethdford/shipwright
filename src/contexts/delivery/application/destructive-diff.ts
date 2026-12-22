/** Scans the lines a change adds for commands that wipe a system (F2). */
import { findDestructiveCommand } from "../../governance";
import { headerPath } from "../../quality";

export interface DiffDestructiveFinding {
  readonly path: string;
  readonly command: string;
  readonly reason: string;
}

/** Prose and test files name such commands without running them. */
const NOT_EXECUTED = /\.(?:mdx?|txt|rst|adoc)$|\.(?:test|spec)\.[cm]?[jt]sx?$|_test\.(?:py|go)$/i;

export function scanDiffForDestructiveCommands(diff: string): readonly DiffDestructiveFinding[] {
  const findings: DiffDestructiveFinding[] = [];
  let path = "";
  let inHunk = false;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("@@ ")) inHunk = true;
    if (!inHunk && line.startsWith("+++ ")) {
      path = headerPath(line.slice(4)) ?? "";
      inHunk = true;
      continue;
    }
    if (!inHunk || !line.startsWith("+") || NOT_EXECUTED.test(path)) continue;
    const added = line.slice(1).trim();
    if (/^(?:#|\/\/|\*)/.test(added)) continue;
    const hit = findDestructiveCommand(added);
    if (hit?.scope === "system") {
      findings.push({ path: path || "unknown file", command: hit.command, reason: hit.reason });
    }
  }
  return findings;
}
