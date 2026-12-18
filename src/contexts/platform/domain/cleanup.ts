/** Pure domain logic for `shipwright cleanup` (F1 — no I/O). */

export type CleanupAction =
  | { readonly kind: "run"; readonly force: boolean }
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly message: string };

export interface PipelineStateSummary {
  readonly status: string;
  readonly issue: string;
  readonly classification: "stale" | "active" | "unknown";
}

export interface CleanupTotals {
  readonly windowsFound: number;
  readonly windowsKilled: number;
  readonly teamsFound: number;
  readonly teamsRemoved: number;
  readonly tasksFound: number;
  readonly tasksRemoved: number;
  readonly artifactsFound: number;
  readonly artifactsRemoved: number;
  readonly checkpointsFound: number;
  readonly checkpointsRemoved: number;
  readonly heartbeatsFound: number;
  readonly heartbeatsRemoved: number;
  readonly branchesFound: number;
  readonly branchesRemoved: number;
  readonly stateReset: number;
}

export function parseCleanupArgs(args: readonly string[]): CleanupAction {
  let force = false;
  for (const arg of args) {
    if (arg === "--force" || arg === "-f") {
      force = true;
    } else if (arg === "--help" || arg === "-h" || arg === "help") {
      return { kind: "help" };
    } else {
      return { kind: "error", message: `Unknown option: ${arg}` };
    }
  }
  return { kind: "run", force };
}

export function renderCleanupHelp(): string {
  return [
    "shipwright cleanup — Clean up orphaned sessions and artifacts",
    "",
    "USAGE",
    "  shipwright cleanup            # Dry-run: show what would be cleaned",
    "  shipwright cleanup --force    # Actually kill sessions and remove files",
  ].join("\n");
}

export function parsePipelineState(content: string): PipelineStateSummary {
  let status = "";
  let issue = "";
  for (const line of content.split("\n")) {
    if (!status && /^status:\s*/.test(line)) {
      status = line.replace(/^status:\s*/, "").trim();
    } else if (!issue && /^issue:\s*/.test(line)) {
      issue = line.replace(/^issue:\s*/, "").trim();
    }
  }
  if (status === "complete" || status === "failed" || status === "idle" || status === "") {
    return { status, issue, classification: "stale" };
  }
  if (status === "running" || status === "paused" || status === "interrupted") {
    return { status, issue, classification: "active" };
  }
  return { status, issue, classification: "unknown" };
}

export function filterOrphanedBranches(
  branches: readonly string[],
  worktreePaths: readonly string[],
): string[] {
  const out: string[] = [];
  for (const raw of branches) {
    const branch = raw.replace(/^\*?\s+/, "").trim();
    if (!branch) continue;
    const slug = branch.split("/").pop() ?? branch;
    const active = worktreePaths.some((wt) => wt.includes(slug));
    if (!active) out.push(branch);
  }
  return out;
}

function sumFound(t: CleanupTotals): number {
  return (
    t.windowsFound +
    t.teamsFound +
    t.tasksFound +
    t.artifactsFound +
    t.checkpointsFound +
    t.heartbeatsFound +
    t.branchesFound +
    t.stateReset
  );
}

function sumCleaned(t: CleanupTotals): number {
  return (
    t.windowsKilled +
    t.teamsRemoved +
    t.tasksRemoved +
    t.artifactsRemoved +
    t.checkpointsRemoved +
    t.heartbeatsRemoved +
    t.branchesRemoved +
    t.stateReset
  );
}

export function formatCleanupSummary(t: CleanupTotals, force: boolean): string[] {
  const lines = ["", "────────────────────────────────────────"];
  if (force) {
    const cleaned = sumCleaned(t);
    if (cleaned > 0) {
      lines.push(`✓ Cleaned ${cleaned} items`);
      lines.push(
        `  windows: ${t.windowsKilled}, teams: ${t.teamsRemoved}, tasks: ${t.tasksRemoved}`,
      );
      lines.push(
        `  artifacts: ${t.artifactsRemoved}, checkpoints: ${t.checkpointsRemoved}, heartbeats: ${t.heartbeatsRemoved}`,
      );
      lines.push(`  branches: ${t.branchesRemoved}, state: ${t.stateReset}`);
    } else {
      lines.push("✓ Nothing to clean up.");
    }
  } else {
    const found = sumFound(t);
    if (found > 0) {
      lines.push(`⚠ Found ${found} items to clean. Run with --force to remove them:`);
      lines.push("  shipwright cleanup --force");
    } else {
      lines.push("✓ Everything is clean. No orphaned sessions or artifacts found.");
    }
  }
  lines.push("");
  return lines;
}
