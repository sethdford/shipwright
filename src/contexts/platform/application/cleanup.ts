/** Use case for `shipwright cleanup` (F2 — depends on ports only). */
import type { CleanupPort } from "../cleanup-ports";
import {
  type CleanupTotals,
  formatCleanupSummary,
  parseCleanupArgs,
  parsePipelineState,
  renderCleanupHelp,
} from "../domain/cleanup";

export interface CleanupIO {
  out(line: string): void;
  err(line: string): void;
}

const SEP = "────────────────────────────────────────";

async function cleanWindows(
  port: CleanupPort,
  force: boolean,
  out: (s: string) => void,
): Promise<{ found: number; killed: number }> {
  out("Tmux Windows");
  out(SEP);
  const wins = await port.listClaudeWindows();
  if (wins.length === 0) {
    out("  No Claude team windows found.");
    return { found: 0, killed: 0 };
  }
  let killed = 0;
  for (const w of wins) {
    if (force) {
      if (await port.killWindow(w.target)) {
        out(`  ✗ Killed: ${w.name} (${w.target})`);
        killed++;
      } else {
        out(`⚠   Could not kill: ${w.name} (${w.target})`);
      }
    } else {
      out(`  ○ Would kill: ${w.name} (${w.target})`);
    }
  }
  return { found: wins.length, killed };
}

async function cleanDirSection(
  title: string,
  emptyMsg: string,
  unit: string,
  entries:
    | readonly { readonly name: string; readonly path: string; readonly count: number }[]
    | null,
  port: CleanupPort,
  force: boolean,
  out: (s: string) => void,
): Promise<{ found: number; removed: number }> {
  out("");
  out(title);
  out(SEP);
  if (!entries) {
    out(`  ${emptyMsg}`);
    return { found: 0, removed: 0 };
  }
  let removed = 0;
  for (const e of entries) {
    if (force) {
      if (await port.removeDir(e.path)) {
        out(`  ✗ Removed: ${e.name}/`);
        removed++;
      }
    } else {
      out(`  ○ Would remove: ${e.name}/ (${e.count} ${unit})`);
    }
  }
  return { found: entries.length, removed };
}

async function cleanArtifacts(
  port: CleanupPort,
  force: boolean,
  out: (s: string) => void,
): Promise<{ found: number; removed: number }> {
  out("");
  out("Pipeline Artifacts  .claude/pipeline-artifacts/");
  out(SEP);
  const art = await port.inspectArtifacts();
  if (!art.exists) {
    out("  No pipeline artifacts directory.");
    return { found: 0, removed: 0 };
  }
  if (art.fileCount === 0) {
    out("  No pipeline artifacts found.");
    return { found: 0, removed: 0 };
  }
  if (force) {
    await port.clearArtifacts();
    out(`  ✗ Cleaned ${art.fileCount} files (${art.sizeHuman})`);
    return { found: art.fileCount, removed: art.fileCount };
  }
  out(`  ○ Would clean: ${art.fileCount} files (${art.sizeHuman})`);
  return { found: art.fileCount, removed: 0 };
}

async function cleanCheckpoints(
  port: CleanupPort,
  force: boolean,
  out: (s: string) => void,
): Promise<{ found: number; removed: number }> {
  out("");
  out("Checkpoints  .claude/pipeline-artifacts/checkpoints/");
  out(SEP);
  const cp = await port.inspectCheckpoints();
  if (!cp.exists) {
    out("  No checkpoint directory.");
    return { found: 0, removed: 0 };
  }
  if (cp.fileCount === 0) {
    out("  No checkpoints found.");
    return { found: 0, removed: 0 };
  }
  if (force) {
    await port.removeCheckpoints();
    out(`  ✗ Removed ${cp.fileCount} checkpoint(s)`);
    return { found: cp.fileCount, removed: cp.fileCount };
  }
  out(`  ○ Would remove: ${cp.fileCount} checkpoint(s)`);
  return { found: cp.fileCount, removed: 0 };
}

async function cleanPipelineState(
  port: CleanupPort,
  force: boolean,
  out: (s: string) => void,
): Promise<number> {
  out("");
  out("Pipeline State  .claude/pipeline-state.md");
  out(SEP);
  const raw = await port.readPipelineState();
  if (raw === null) {
    out("  No pipeline state file.");
    return 0;
  }
  const parsed = parsePipelineState(raw);
  const suffix = parsed.issue ? `, issue #${parsed.issue}` : "";
  if (parsed.classification === "stale") {
    if (force) {
      await port.removePipelineState();
      out(`  ✗ Removed stale state (was: ${parsed.status || "empty"}${suffix})`);
      return 1;
    }
    out(`  ○ Would remove: status=${parsed.status || "empty"}${suffix}`);
    return 0;
  }
  if (parsed.classification === "active") {
    out(`  ● Active pipeline: status=${parsed.status}${suffix} (skipping)`);
  } else {
    out(`  Unknown state: ${parsed.status}`);
  }
  return 0;
}

async function cleanHeartbeats(
  port: CleanupPort,
  force: boolean,
  out: (s: string) => void,
): Promise<{ found: number; removed: number }> {
  out("");
  out("Heartbeats  ~/.shipwright/heartbeats/");
  out(SEP);
  const threshold = await port.heartbeatStaleSeconds();
  const stale = await port.listStaleHeartbeats(threshold);
  if (!stale) {
    out("  No heartbeat directory.");
    return { found: 0, removed: 0 };
  }
  let removed = 0;
  for (const hb of stale) {
    if (force) {
      if (await port.removeFile(hb.path)) {
        out(`  ✗ Removed: ${hb.name} (stale >1h)`);
        removed++;
      }
    } else {
      out(`  ○ Would remove: ${hb.name} (${Math.floor(hb.ageSeconds / 60)}m old)`);
    }
  }
  if (stale.length === 0) out("  No stale heartbeats.");
  return { found: stale.length, removed };
}

async function cleanBranches(
  port: CleanupPort,
  force: boolean,
  out: (s: string) => void,
): Promise<{ found: number; removed: number }> {
  out("");
  out("Orphaned Branches  pipeline/* and daemon/*");
  out(SEP);
  const info = await port.listOrphanedBranches();
  if (!info.inGitRepo) {
    out("  Not in a git repository.");
    return { found: 0, removed: 0 };
  }
  let removed = 0;
  for (const branch of info.orphaned) {
    if (force) {
      await port.deleteBranch(branch);
      removed++;
      out(`  ✗ Deleted: ${branch}`);
    } else {
      out(`  ○ Would delete: ${branch}`);
    }
  }
  if (info.orphaned.length === 0) out("  No orphaned branches.");
  return { found: info.orphaned.length, removed };
}

async function cleanSessions(port: CleanupPort, force: boolean, out: (s: string) => void) {
  const win = await cleanWindows(port, force, out);
  const teams = await cleanDirSection(
    "Team Configs  ~/.claude/teams/",
    "No team configs found.",
    "files",
    await port.listTeamDirs(),
    port,
    force,
    out,
  );
  const tasks = await cleanDirSection(
    "Task Lists  ~/.claude/tasks/",
    "No task directories found.",
    "tasks",
    await port.listTaskDirs(),
    port,
    force,
    out,
  );
  return {
    windowsFound: win.found,
    windowsKilled: win.killed,
    teamsFound: teams.found,
    teamsRemoved: teams.removed,
    tasksFound: tasks.found,
    tasksRemoved: tasks.removed,
  };
}

async function executeCleanup(
  port: CleanupPort,
  force: boolean,
  out: (s: string) => void,
): Promise<CleanupTotals> {
  const sessions = await cleanSessions(port, force, out);
  const art = await cleanArtifacts(port, force, out);
  const cp = await cleanCheckpoints(port, force, out);
  const stateReset = await cleanPipelineState(port, force, out);
  const hb = await cleanHeartbeats(port, force, out);
  const br = await cleanBranches(port, force, out);
  return {
    ...sessions,
    artifactsFound: art.found,
    artifactsRemoved: art.removed,
    checkpointsFound: cp.found,
    checkpointsRemoved: cp.removed,
    heartbeatsFound: hb.found,
    heartbeatsRemoved: hb.removed,
    branchesFound: br.found,
    branchesRemoved: br.removed,
    stateReset,
  };
}

export async function runCleanup(
  args: readonly string[],
  port: CleanupPort,
  io: CleanupIO,
): Promise<number> {
  const action = parseCleanupArgs(args);
  if (action.kind === "help") {
    io.out(renderCleanupHelp());
    return 0;
  }
  if (action.kind === "error") {
    io.err(`✗ ${action.message}`);
    return 1;
  }
  io.out("");
  io.out(
    action.force
      ? "▸ Cleaning up Claude team sessions (FORCE MODE)"
      : "▸ Scanning for orphaned Claude team sessions (dry-run)",
  );
  io.out("");
  const totals = await executeCleanup(port, action.force, io.out);
  for (const line of formatCleanupSummary(totals, action.force)) io.out(line);
  return 0;
}
