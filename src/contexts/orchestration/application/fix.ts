import {
  computeFixFinalStatus,
  extractPrUrl,
  type FixCliOptions,
  type FixRepoEntry,
  type FixSessionState,
  formatEventJsonLine,
  formatFixDuration,
  parseFixArgs,
  parseFixSession,
  parseReposFromText,
  sanitizeFixBranch,
  serializeFixSession,
} from "../domain/fix";
import {
  renderFixDryRun,
  renderFixHeader,
  renderFixHelp,
  renderFixStatus,
  renderFixSummary,
} from "../domain/fix-render";
import type { FixPorts } from "../fix-ports";
import { appendDaemonEvent } from "./daemon-journal";

export interface FixOutputIO {
  out(text: string): void;
  err(text: string): void;
}

async function emitFixEvent(
  ports: FixPorts,
  type: string,
  fields: Readonly<Record<string, string | number>>,
): Promise<void> {
  const ms = ports.now();
  const iso = new Date(ms).toISOString();
  const epoch = Math.floor(ms / 1000);
  await appendDaemonEvent(ports.durability, type, iso, { ...fields, ts_epoch: epoch }, "fix");
  ports.fs.appendText(ports.eventsPath, formatEventJsonLine(type, fields, iso, epoch));
}

function loadStatusSessions(ports: FixPorts): FixSessionState[] {
  const names = ports.fs
    .listDir(ports.fixDir)
    .filter((n) => n.startsWith("fix-") && n.endsWith(".json"))
    .sort()
    .reverse();
  const out: FixSessionState[] = [];
  for (const name of names) {
    const raw = ports.fs.readText(ports.fs.join(ports.fixDir, name));
    if (!raw.ok) continue;
    const parsed = parseFixSession(raw.value);
    if (parsed) out.push(parsed);
  }
  return out;
}

function resolveRepoList(
  opts: FixCliOptions,
  ports: FixPorts,
  io: FixOutputIO,
): readonly string[] | null {
  const repos = [...opts.repos];
  if (opts.reposFrom) {
    const read = ports.fs.exists(opts.reposFrom) ? ports.fs.readText(opts.reposFrom) : null;
    if (!read || !read.ok) {
      io.err(`✗ Repos file not found: ${opts.reposFrom}`);
      return null;
    }
    repos.push(...parseReposFromText(read.value));
  }
  if (!opts.goal) {
    io.err("✗ Goal is required.");
    io.out('  Example: shipwright fix "Update lodash to 4.17.21" --repos ~/api,~/web');
    return null;
  }
  if (repos.length === 0) {
    io.err("✗ No repos specified. Use --repos or --repos-from.");
    return null;
  }
  return repos;
}

function validateRepos(
  rawRepos: readonly string[],
  ports: FixPorts,
  io: FixOutputIO,
): readonly string[] | null {
  const expanded: string[] = [];
  for (const repo of rawRepos) {
    const full = ports.fs.expandHome(repo);
    if (!ports.fs.isDir(full)) {
      io.err(`✗ Repo directory not found: ${full}`);
      return null;
    }
    if (!ports.fs.isDir(ports.fs.join(full, ".git"))) {
      io.out(`⚠ Not a git repo: ${full} (skipping)`);
    }
    expanded.push(full);
  }
  return expanded;
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const max = Math.max(1, limit);
  let cursor = 0;
  const slots = Array.from({ length: Math.min(max, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      if (item !== undefined) await worker(item);
    }
  });
  await Promise.all(slots);
}

interface ExecContext {
  readonly opts: FixCliOptions;
  readonly ports: FixPorts;
  readonly io: FixOutputIO;
  readonly sessionId: string;
  readonly stateFile: string;
  readonly logDir: string;
  readonly branchName: string;
  state: FixSessionState;
}

function persistRepoPatch(ctx: ExecContext, name: string, patch: Partial<FixRepoEntry>): void {
  ctx.state = {
    ...ctx.state,
    repos: ctx.state.repos.map((r) => (r.name === name ? { ...r, ...patch } : r)),
  };
  ctx.ports.fs.writeText(ctx.stateFile, serializeFixSession(ctx.state));
}

async function recordRepoOutcome(
  ctx: ExecContext,
  rname: string,
  exitCode: number,
  output: string,
  dur: string,
): Promise<boolean> {
  ctx.ports.fs.writeText(ctx.ports.fs.join(ctx.logDir, `${rname}.log`), output);
  if (exitCode === 0) {
    const prUrl = extractPrUrl(output);
    ctx.io.out(`✓   ${rname}: pass`);
    await emitFixEvent(ctx.ports, "fix.repo.completed", {
      repo: rname,
      status: "pass",
      pr_url: prUrl,
      session: ctx.sessionId,
    });
    persistRepoPatch(ctx, rname, { status: "pass", prUrl, duration: dur });
    return true;
  }
  ctx.io.err(`✗   ${rname}: fail`);
  await emitFixEvent(ctx.ports, "fix.repo.completed", {
    repo: rname,
    status: "fail",
    session: ctx.sessionId,
  });
  persistRepoPatch(ctx, rname, { status: "fail", duration: dur });
  return false;
}

async function runSingleRepo(ctx: ExecContext, repoPath: string): Promise<boolean> {
  const rname = ctx.ports.fs.basename(repoPath);
  ctx.io.out(`▸ Starting: ${rname}`);
  await emitFixEvent(ctx.ports, "fix.repo.started", { repo: rname, session: ctx.sessionId });
  persistRepoPatch(ctx, rname, { status: "running" });

  const startEpoch = Math.floor(ctx.ports.now() / 1000);
  const res = await ctx.ports.runner.runRepoFix({
    repoPath,
    branchName: ctx.branchName,
    goal: ctx.opts.goal,
    template: ctx.opts.template,
    model: ctx.opts.model,
    effort: ctx.opts.effort,
    fallbackModel: ctx.opts.fallbackModel,
  });
  const dur = formatFixDuration(Math.floor(ctx.ports.now() / 1000) - startEpoch);
  return recordRepoOutcome(ctx, rname, res.exitCode, res.output, dur);
}

function createExecContext(
  opts: FixCliOptions,
  expandedRepos: readonly string[],
  branchName: string,
  ports: FixPorts,
  io: FixOutputIO,
  startMs: number,
): ExecContext {
  const sessionId = `fix-${Math.floor(startMs / 1000)}`;
  const stateFile = ports.fs.join(ports.fixDir, `${sessionId}.json`);
  const logDir = ports.fs.join(ports.fixDir, `${sessionId}-logs`);
  ports.fs.mkdirp(ports.fixDir);
  ports.fs.mkdirp(logDir);
  const repos: FixRepoEntry[] = expandedRepos.map((path) => ({
    name: ports.fs.basename(path),
    path,
    status: "pending",
    prUrl: "-",
    duration: "-",
    pid: 0,
  }));
  return {
    opts,
    ports,
    io,
    sessionId,
    stateFile,
    logDir,
    branchName,
    state: {
      goal: opts.goal,
      branch: branchName,
      template: opts.template,
      started: new Date(startMs).toISOString(),
      sessionId,
      status: "running",
      repos,
    },
  };
}

async function executeFixRun(
  opts: FixCliOptions,
  expandedRepos: readonly string[],
  branchName: string,
  ports: FixPorts,
  io: FixOutputIO,
): Promise<number> {
  const startMs = ports.now();
  const startEpoch = Math.floor(startMs / 1000);
  const ctx = createExecContext(opts, expandedRepos, branchName, ports, io, startMs);
  ports.fs.writeText(ctx.stateFile, serializeFixSession(ctx.state));
  await emitFixEvent(ports, "fix.started", {
    goal: opts.goal,
    repos: expandedRepos.length,
    template: opts.template,
    session: ctx.sessionId,
  });
  io.out(`▸ Waiting for ${expandedRepos.length} pipelines to complete...`);
  let successCount = 0;
  let failCount = 0;
  await runWithConcurrency(expandedRepos, opts.maxParallel, async (repoPath) => {
    if (await runSingleRepo(ctx, repoPath)) successCount += 1;
    else failCount += 1;
  });
  const totalDur = Math.floor(ports.now() / 1000) - startEpoch;
  const finalStatus = computeFixFinalStatus(successCount, failCount);
  ctx.state = { ...ctx.state, status: finalStatus, totalDuration: formatFixDuration(totalDur) };
  ports.fs.writeText(ctx.stateFile, serializeFixSession(ctx.state));
  await emitFixEvent(ports, "fix.completed", {
    goal: opts.goal,
    session: ctx.sessionId,
    success: successCount,
    fail: failCount,
    total: expandedRepos.length,
    duration: totalDur,
    status: finalStatus,
  });
  io.out(renderFixSummary(ctx.state, successCount, failCount, totalDur, ctx.logDir));
  return 0;
}

export async function runFixCommand(
  args: readonly string[],
  ports: FixPorts,
  io: FixOutputIO,
): Promise<number> {
  const opts = parseFixArgs(args);
  if (opts.action === "help") {
    io.out(renderFixHelp());
    return 0;
  }
  if (opts.action === "status") {
    io.out(renderFixStatus(loadStatusSessions(ports)));
    return 0;
  }
  const rawRepos = resolveRepoList(opts, ports, io);
  if (!rawRepos) return 1;
  const expanded = validateRepos(rawRepos, ports, io);
  if (!expanded) return 1;
  const branchName = `${opts.branchPrefix}${sanitizeFixBranch(opts.goal)}`;
  io.out(renderFixHeader(opts, branchName, expanded.length));
  if (opts.dryRun) {
    io.out(renderFixDryRun(opts, expanded, branchName));
    return 0;
  }
  return executeFixRun(opts, expanded, branchName, ports, io);
}
