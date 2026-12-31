/** Application use cases for `shipwright fix`. */
import { eventLine } from "../../../shared/kernel/event-log";
import { formatDuration, trimEndChars } from "../../../shared/kernel/text";
import {
  expandTilde,
  extractPrUrl,
  type FixRepoState,
  type FixRunOptions,
  type FixSessionState,
  fixStatusIcon,
  parseFixArgs,
  parseFixState,
  parseReposFile,
  renderFixHeader,
  renderFixHelp,
  renderFixSummary,
  sanitizeBranchName,
  serializeFixState,
} from "../domain/fix";
import type { FixIO, FixPort } from "../fix-ports";

interface FixRunCtx {
  readonly port: FixPort;
  readonly io: FixIO;
  readonly opts: FixRunOptions;
  readonly initial: FixSessionState;
  readonly repoStates: FixRepoState[];
  readonly stateFile: string;
  readonly logDir: string;
  readonly startEpoch: number;
}

const basename = (p: string) => trimEndChars(p, "/").split("/").at(-1) || p;

const emit = (port: FixPort, type: string, fields: Readonly<Record<string, string | number>>) =>
  port.emitEventLine(type, fields, eventLine(port.nowIso(), type, fields));

function cmdFixStatus(port: FixPort, io: FixIO): number {
  const files = port.listSessionStateFiles();
  if (files.length === 0) {
    io.out("▸ No fix sessions found.");
    return 0;
  }
  io.out("═══ Fix Sessions ═══\n");
  for (const file of files) {
    const raw = port.readTextFile(file);
    const state = raw ? parseFixState(raw) : null;
    if (!state) continue;
    io.out(`  ${state.goal}`);
    io.out(
      `    Status: ${state.status}  |  Repos: ${state.repos.length}  |  Started: ${state.started}`,
    );
    for (const r of state.repos) {
      const icon = fixStatusIcon(r);
      io.out(`      ${icon} ${r.name}  ${r.status}  ${r.pr_url || "-"}`);
    }
    io.out("");
  }
  return 0;
}

function resolveAndValidateRepos(port: FixPort, io: FixIO, opts: FixRunOptions): string[] | null {
  const rawRepos = [...opts.repos];
  if (opts.reposFrom) {
    const content = port.readTextFile(opts.reposFrom);
    if (content === null) {
      io.err(`✗ Repos file not found: ${opts.reposFrom}`);
      return null;
    }
    rawRepos.push(...parseReposFile(content));
  }
  if (!opts.goal) {
    io.err("✗ Goal is required.");
    io.out('  Example: shipwright fix "Update lodash to 4.17.21" --repos ~/api,~/web');
    return null;
  }
  if (rawRepos.length === 0) {
    io.err("✗ No repos specified. Use --repos or --repos-from.");
    return null;
  }
  const expanded: string[] = [];
  for (const r of rawRepos) {
    const abs = expandTilde(r, port.homeDir());
    if (!port.dirExists(abs)) {
      io.err(`✗ Repo directory not found: ${abs}`);
      return null;
    }
    if (!port.isGitRepo(abs)) io.out(`⚠ Not a git repo: ${abs} (skipping)`);
    expanded.push(abs);
  }
  return expanded;
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let idx = 0;
  const slots = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      if (current !== undefined) await worker(current);
    }
  });
  await Promise.all(slots);
}

async function runOneRepo(rc: FixRunCtx, entry: FixRepoState): Promise<boolean> {
  const { port, io, opts, initial, repoStates, stateFile, logDir } = rc;
  io.out(`▸ Starting: ${entry.name}`);
  await emit(port, "fix.repo.started", { repo: entry.name, session: initial.session_id });
  const idx = repoStates.findIndex((r) => r.name === entry.name);
  if (idx >= 0) repoStates[idx] = { ...entry, status: "running" };
  port.writeStateFile(stateFile, serializeFixState({ ...initial, repos: repoStates }));

  const res = await port.runRepoPipeline(entry.path, initial.branch, opts);
  port.writeRepoLog(`${logDir}/${entry.name}.log`, res.logOutput);
  const prUrl = res.ok ? extractPrUrl(res.logOutput) : "-";
  const dur = formatDuration(res.durationSecs);
  const status = res.ok ? "pass" : "fail";
  if (res.ok) io.out(`✓   ${entry.name}: pass`);
  else io.err(`✗   ${entry.name}: fail`);
  if (idx >= 0) repoStates[idx] = { ...entry, status, pr_url: prUrl, duration: dur };
  port.writeStateFile(stateFile, serializeFixState({ ...initial, repos: repoStates }));
  const fields: Record<string, string | number> = res.ok
    ? { repo: entry.name, status, pr_url: prUrl, session: initial.session_id }
    : { repo: entry.name, status, session: initial.session_id };
  await emit(port, "fix.repo.completed", fields);
  return res.ok;
}

function finalStatusFor(successCount: number, failCount: number) {
  if (successCount === 0) return "failed";
  if (failCount > 0) return "partial";
  return "completed";
}

async function finalizeFixSession(
  rc: FixRunCtx,
  successCount: number,
  failCount: number,
): Promise<number> {
  const { port, io, opts, initial, repoStates, stateFile, logDir, startEpoch } = rc;
  const totalDur = Math.max(0, port.nowEpoch() - startEpoch);
  const finalStatus = finalStatusFor(successCount, failCount);
  port.writeStateFile(
    stateFile,
    serializeFixState({
      ...initial,
      status: finalStatus,
      total_duration: formatDuration(totalDur),
      repos: repoStates,
    }),
  );
  await emit(port, "fix.completed", {
    goal: opts.goal,
    session: initial.session_id,
    success: successCount,
    fail: failCount,
    total: repoStates.length,
    duration: totalDur,
    status: finalStatus,
  });
  io.out(renderFixSummary(opts.goal, repoStates, successCount, failCount, totalDur, logDir));
  return 0;
}

function initFixRunCtx(
  port: FixPort,
  io: FixIO,
  opts: FixRunOptions,
  expanded: readonly string[],
  branch: string,
): FixRunCtx {
  const startEpoch = port.nowEpoch();
  const sessionId = `fix-${startEpoch}`;
  const stateFile = `${port.fixDir()}/${sessionId}.json`;
  const logDir = `${port.fixDir()}/${sessionId}-logs`;
  port.ensureDir(port.fixDir());
  port.ensureDir(logDir);
  const initial: FixSessionState = {
    goal: opts.goal,
    branch,
    template: opts.template,
    started: port.nowIso(),
    session_id: sessionId,
    status: "running",
    repos: expanded.map((p) => ({
      name: basename(p),
      path: p,
      status: "pending",
      pr_url: "-",
      duration: "-",
      pid: 0,
    })),
  };
  return {
    port,
    io,
    opts,
    initial,
    repoStates: initial.repos.map((r) => ({ ...r })),
    stateFile,
    logDir,
    startEpoch,
  };
}

async function executeLiveFix(
  port: FixPort,
  io: FixIO,
  opts: FixRunOptions,
  expanded: readonly string[],
  branch: string,
): Promise<number> {
  const rc = initFixRunCtx(port, io, opts, expanded, branch);
  port.writeStateFile(rc.stateFile, serializeFixState(rc.initial));
  await emit(port, "fix.started", {
    goal: opts.goal,
    repos: expanded.length,
    template: opts.template,
    session: rc.initial.session_id,
  });
  io.out(`▸ Waiting for ${expanded.length} pipelines to complete...\n`);
  let successCount = 0;
  let failCount = 0;
  await runWithConcurrency(rc.initial.repos, opts.maxParallel, async (entry) => {
    if (await runOneRepo(rc, entry)) successCount++;
    else failCount++;
  });
  return finalizeFixSession(rc, successCount, failCount);
}

export async function runFix(args: readonly string[], port: FixPort, io: FixIO): Promise<number> {
  const parsed = parseFixArgs(args);
  if (parsed.kind === "help") {
    io.out(renderFixHelp());
    return 0;
  }
  if (parsed.kind === "status") return cmdFixStatus(port, io);
  if (parsed.kind === "error") {
    io.err(`✗ ${parsed.message}`);
    return 1;
  }
  const expanded = resolveAndValidateRepos(port, io, parsed.opts);
  if (!expanded) return 1;
  const branch = `${parsed.opts.branchPrefix}${sanitizeBranchName(parsed.opts.goal)}`;
  io.out(renderFixHeader(parsed.opts, expanded.length, branch));
  if (parsed.opts.dryRun) {
    io.out("▸ Dry run — would execute:");
    for (const repoPath of expanded) {
      io.out(`  cd ${repoPath} && git checkout -b ${branch}`);
      io.out(
        `  shipwright pipeline start --goal "${parsed.opts.goal}" --pipeline ${parsed.opts.template} --skip-gates\n`,
      );
    }
    return 0;
  }
  return executeLiveFix(port, io, parsed.opts, expanded, branch);
}
