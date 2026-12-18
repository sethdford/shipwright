/** Application use case for `shipwright reaper`. Pure F2 — depends only on ReaperPort. */
import {
  findOrphanedTeams,
  isClaudeWindow,
  type ReaperOptions,
  type ReaperParseResult,
  renderReaperHelp,
  shouldReapPane,
} from "../domain/reaper";
import type { ReaperPort } from "../reaper-ports";

export interface ReaperIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

interface ScanCounts {
  readonly reaped: number;
  readonly skipped: number;
  readonly scanned: number;
}

async function scanAndReap(
  opts: ReaperOptions,
  port: ReaperPort,
  io: ReaperIO,
): Promise<ScanCounts> {
  let reaped = 0;
  let skipped = 0;
  let scanned = 0;
  const panes = await port.listPanes();
  for (const pane of panes) {
    if (!isClaudeWindow(pane.windowName)) continue;
    scanned++;
    const label = pane.paneTitle || "<untitled>";
    const decision = shouldReapPane(pane, opts.gracePeriod);
    if (decision.reap) {
      if (opts.dryRun) {
        io.out(`  ○ Would reap: ${label} (${pane.paneId}) — ${decision.reason}`);
      } else if (await port.killPane(pane.paneId)) {
        io.out(`  ✗ Reaped: ${label} (${pane.paneId}) — ${decision.reason}`);
        if (opts.logFile) {
          port.appendLog(
            opts.logFile,
            `REAP pane=${pane.paneId} title=${pane.paneTitle} reason=${decision.reason}`,
          );
        }
      } else {
        io.err(`⚠   Could not kill pane: ${pane.paneId}`);
      }
      reaped++;
    } else {
      if (opts.verbose) {
        io.out(`    skip: ${label} (${pane.paneId}) — ${decision.reason}`);
      }
      skipped++;
    }
  }
  return { reaped, skipped, scanned };
}

async function cleanupEmptyWindows(
  opts: ReaperOptions,
  port: ReaperPort,
  io: ReaperIO,
): Promise<number> {
  let killed = 0;
  const windows = await port.listWindows();
  for (const win of windows) {
    if (!isClaudeWindow(win.name) || win.paneCount !== 0) continue;
    if (opts.dryRun) {
      io.out(`  ○ Would kill empty window: ${win.name}`);
    } else if (await port.killWindow(win.target)) {
      io.out(`  ✗ Killed empty window: ${win.name}`);
      if (opts.logFile) {
        port.appendLog(opts.logFile, `KILL_WINDOW window=${win.name} target=${win.target}`);
      }
      killed++;
    }
  }
  return killed;
}

async function cleanupTeamDirs(
  opts: ReaperOptions,
  port: ReaperPort,
  io: ReaperIO,
): Promise<number> {
  const teams = port.listTeamDirs();
  if (teams.length === 0) return 0;
  const windows = await port.listWindows();
  const orphaned = findOrphanedTeams(
    teams,
    windows.map((w) => w.name),
  );
  let cleaned = 0;
  for (const team of orphaned) {
    if (opts.dryRun) {
      io.out(`  ○ Would remove team dir: ${team}/`);
      if (port.hasTaskDir(team)) io.out(`  ○ Would remove task dir: ${team}/`);
      continue;
    }
    if (port.removeTeamDir(team)) {
      io.out(`  ✗ Removed team dir: ${team}/`);
      if (opts.logFile) port.appendLog(opts.logFile, `CLEAN_TEAM team=${team}`);
      cleaned++;
    }
    if (port.hasTaskDir(team) && port.removeTaskDir(team)) {
      io.out(`  ✗ Removed task dir: ${team}/`);
      if (opts.logFile) port.appendLog(opts.logFile, `CLEAN_TASKS team=${team}`);
    }
  }
  return cleaned;
}

function printOneshotSummary(opts: ReaperOptions, counts: ScanCounts, io: ReaperIO): void {
  io.out("");
  io.out("────────────────────────────────────────");
  if (opts.dryRun) {
    io.out(
      counts.reaped > 0
        ? `⚠ Would reap ${counts.reaped} pane(s). Run without --dry-run to execute.`
        : `✓ All ${counts.scanned} pane(s) are healthy. Nothing to reap.`,
    );
  } else {
    io.out(
      counts.reaped > 0
        ? `✓ Reaped ${counts.reaped} pane(s), skipped ${counts.skipped}.`
        : `✓ All ${counts.scanned} pane(s) are healthy. Nothing to reap.`,
    );
  }
  io.out("");
}

async function runOneshot(opts: ReaperOptions, port: ReaperPort, io: ReaperIO): Promise<number> {
  const modeNote = opts.dryRun
    ? `(dry-run, grace: ${opts.gracePeriod}s)`
    : `(grace: ${opts.gracePeriod}s)`;
  io.out("");
  io.out(`▸ Reaper scan ${modeNote}`);
  io.out("");
  io.out("Agent Panes");
  io.out("────────────────────────────────────────");
  const counts = await scanAndReap(opts, port, io);
  if (counts.scanned === 0) io.out("  No Claude team panes found.");
  io.out("");
  io.out("Empty Windows");
  io.out("────────────────────────────────────────");
  const winKilled =
    counts.reaped > 0 || opts.dryRun ? await cleanupEmptyWindows(opts, port, io) : 0;
  if (winKilled === 0 && !opts.dryRun) io.out("  None.");
  io.out("");
  io.out("Team Directories");
  io.out("────────────────────────────────────────");
  const dirsCleaned = await cleanupTeamDirs(opts, port, io);
  if (dirsCleaned === 0 && !opts.dryRun) io.out("  None to clean.");
  printOneshotSummary(opts, counts, io);
  await port.emitEvent("reaper.scan", { ...counts, dry_run: opts.dryRun });
  return 0;
}

async function runWatchTick(opts: ReaperOptions, port: ReaperPort, io: ReaperIO): Promise<void> {
  const counts = await scanAndReap(opts, port, io);
  if (counts.reaped > 0) {
    const winKilled = await cleanupEmptyWindows(opts, port, io);
    const dirsCleaned = await cleanupTeamDirs(opts, port, io);
    if (opts.logFile) {
      port.appendLog(
        opts.logFile,
        `SCAN reaped=${counts.reaped} skipped=${counts.skipped} windows_killed=${winKilled} dirs_cleaned=${dirsCleaned}`,
      );
    }
  } else if (opts.verbose) {
    io.out(`  [${port.nowTimeStr()}] scanned ${counts.scanned}, all healthy`);
  }
}

async function runWatch(
  opts: ReaperOptions,
  port: ReaperPort,
  io: ReaperIO,
  maxIterations?: number,
): Promise<number> {
  const lock = port.acquirePidLock();
  if (!lock.acquired) {
    io.err(
      `⚠ Reaper already running (PID ${lock.existingPid}). Stop it first or remove ${lock.pidFile}`,
    );
    return 1;
  }
  const pid = port.currentPid();
  io.out(
    `▸ Reaper watching (interval: ${opts.interval}s, grace: ${opts.gracePeriod}s, PID: ${pid})`,
  );
  if (opts.logFile) {
    port.appendLog(
      opts.logFile,
      `START interval=${opts.interval} grace=${opts.gracePeriod} pid=${pid}`,
    );
  }
  io.out("");
  try {
    let iter = 0;
    while (maxIterations === undefined || iter < maxIterations) {
      iter++;
      await runWatchTick(opts, port, io);
      if (maxIterations === undefined || iter < maxIterations) {
        await port.sleepMs(opts.interval * 1000);
      }
    }
  } finally {
    port.releasePidLock();
  }
  return 0;
}

export async function runReaper(
  parsed: ReaperParseResult,
  port: ReaperPort,
  io: ReaperIO,
  maxWatchIterations?: number,
): Promise<number> {
  if (parsed.kind === "help") {
    io.out(renderReaperHelp());
    return 0;
  }
  if (parsed.kind === "error") {
    io.err(`✗ ${parsed.message}`);
    io.out("");
    io.out(renderReaperHelp());
    return 1;
  }
  if (parsed.options.watch) return runWatch(parsed.options, port, io, maxWatchIterations);
  return runOneshot(parsed.options, port, io);
}
