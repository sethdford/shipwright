import {
  defaultWorktreeBranch,
  isSafeWorktreePath,
  leavesWorktreeDir,
  renderWorktreeList,
  renderWorktreeStatus,
  type WorktreeAction,
  type WorktreeEntry,
} from "../domain/worktree";
import type { AgentWorktreePort } from "../worktree-ports";

export interface WorktreeOutput {
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
  readonly exitCode: number;
}

function out(stdout: string[], stderr: string[] = [], exitCode = 0): WorktreeOutput {
  return { stdout, stderr, exitCode };
}

function worktreeDirOf(repoRoot: string): string {
  return `${repoRoot}/.worktrees`;
}

async function createOne(
  port: AgentWorktreePort,
  repoRoot: string,
  name: string,
  customBranch?: string,
): Promise<WorktreeOutput> {
  const branch = customBranch ?? defaultWorktreeBranch(name);
  const dir = worktreeDirOf(repoRoot);
  if (leavesWorktreeDir(dir, name)) {
    return out([], [`✗ Worktree name '${name}' leads out of ${dir}. Nothing was created.`], 1);
  }
  const target = `${dir}/${name}`;
  if (await port.dirExists(target)) {
    return out([`⚠ Worktree '${name}' already exists at ${target}`]);
  }
  const stdout: string[] = [];
  if (await port.ensureGitignore(repoRoot)) stdout.push("▸ Added .worktrees/ to .gitignore");
  await port.ensureDir(dir);
  await port.createBranch(repoRoot, branch);
  const added = await port.addWorktree(repoRoot, target, branch);
  if (!added.ok) return out(stdout, [`✗ ${added.error.message}`], 1);
  stdout.push(`✓ Created worktree: ${name} → ${target} (branch: ${branch})`);
  return out(stdout);
}

async function collectEntries(
  port: AgentWorktreePort,
  repoRoot: string,
  includeDirty: boolean,
): Promise<{ readonly mainBranch: string; readonly entries: readonly WorktreeEntry[] }> {
  const dir = worktreeDirOf(repoRoot);
  const mainBranch = await port.currentBranch(repoRoot);
  if (!(await port.dirExists(dir))) return { mainBranch, entries: [] };
  const names = await port.listWorktreeDirs(dir);
  const entries: WorktreeEntry[] = [];
  for (const name of names) {
    const branch = defaultWorktreeBranch(name);
    const ahead = await port.revCount(repoRoot, mainBranch, branch);
    const behind = await port.revCount(repoRoot, branch, mainBranch);
    const dirty = includeDirty ? await port.isDirty(`${dir}/${name}`) : undefined;
    entries.push({ name, branch, ahead, behind, dirty });
  }
  return { mainBranch, entries };
}

async function syncOne(
  port: AgentWorktreePort,
  repoRoot: string,
  name: string,
): Promise<WorktreeOutput> {
  const target = `${worktreeDirOf(repoRoot)}/${name}`;
  if (!(await port.dirExists(target))) {
    return out([], [`✗ Worktree '${name}' does not exist.`], 1);
  }
  const stdout = [`▸ Syncing ${name} with main...`];
  const synced = await port.syncWithMain(target);
  if (!synced.ok) {
    stdout.push(`⚠ Merge conflict in ${name} — resolve manually in ${target}`);
    return out(stdout, [], 1);
  }
  stdout.push(`✓ Synced ${name} with latest main`);
  return out(stdout);
}

async function syncAll(port: AgentWorktreePort, repoRoot: string): Promise<WorktreeOutput> {
  const dir = worktreeDirOf(repoRoot);
  if (!(await port.dirExists(dir))) return out(["⚠ No worktrees found."]);
  const names = await port.listWorktreeDirs(dir);
  const stdout: string[] = [];
  const stderr: string[] = [];
  let failed = 0;
  for (const name of names) {
    const res = await syncOne(port, repoRoot, name);
    stdout.push(...res.stdout);
    stderr.push(...res.stderr);
    if (res.exitCode !== 0) failed++;
  }
  stdout.push("");
  stdout.push(
    failed > 0
      ? `⚠ Synced ${names.length} worktrees, ${failed} had conflicts`
      : `✓ Synced ${names.length} worktrees`,
  );
  return out(stdout, stderr, 0);
}

async function mergeOne(
  port: AgentWorktreePort,
  repoRoot: string,
  name: string,
): Promise<WorktreeOutput> {
  const branch = defaultWorktreeBranch(name);
  const current = await port.currentBranch(repoRoot);
  if (!(await port.verifyBranch(repoRoot, branch))) {
    return out([], [`✗ Branch '${branch}' does not exist.`], 1);
  }
  const stdout = [`▸ Merging ${branch} into ${current}...`];
  const merged = await port.mergeBranch(repoRoot, branch);
  if (!merged.ok) {
    stdout.push("  Resolve conflicts, then run: git merge --continue");
    return out(stdout, [`✗ Merge conflict merging ${branch}`], 1);
  }
  stdout.push(`✓ Merged ${branch} into ${current}`);
  return out(stdout);
}

async function mergeAll(port: AgentWorktreePort, repoRoot: string): Promise<WorktreeOutput> {
  const dir = worktreeDirOf(repoRoot);
  if (!(await port.dirExists(dir))) return out(["⚠ No worktrees found."]);
  const names = await port.listWorktreeDirs(dir);
  const stdout: string[] = [];
  const stderr: string[] = [];
  for (const name of names) {
    const res = await mergeOne(port, repoRoot, name);
    stdout.push(...res.stdout);
    stderr.push(...res.stderr);
    if (res.exitCode !== 0) {
      stderr.push(`✗ Stopping merge-all due to conflict in ${name}`);
      stdout.push("  Resolve the conflict, then re-run: shipwright worktree merge-all");
      return out(stdout, stderr, 1);
    }
  }
  stdout.push("", `✓ Merged ${names.length} worktree branches`);
  return out(stdout, stderr, 0);
}

async function removeOne(
  port: AgentWorktreePort,
  repoRoot: string,
  name: string,
): Promise<WorktreeOutput> {
  const dir = worktreeDirOf(repoRoot);
  const target = `${dir}/${name}`;
  const branch = defaultWorktreeBranch(name);
  if (!(await port.dirExists(target))) {
    return out([], [`✗ Worktree '${name}' does not exist.`], 1);
  }
  const stdout: string[] = [];
  const sizeMb = await port.dirSizeMb(target);
  const removed = await port.removeWorktreeGit(repoRoot, target);
  if (!removed) {
    stdout.push(`⚠ Could not cleanly remove worktree ${name}, forcing...`);
    if (!isSafeWorktreePath(dir, target)) {
      return out(stdout, [`✗ Worktree path invalid (not under ${dir}): ${target}`], 1);
    }
    await port.forceRemoveDir(target);
  }
  await port.pruneWorktrees(repoRoot);
  await port.deleteBranch(repoRoot, branch);
  stdout.push(`✓ Removed worktree: ${name} (freed ${sizeMb}MB)`);
  return out(stdout);
}

async function cleanupAll(port: AgentWorktreePort, repoRoot: string): Promise<WorktreeOutput> {
  const dir = worktreeDirOf(repoRoot);
  if (!(await port.dirExists(dir))) {
    return out(["✓ Nothing to clean up — no .worktrees/ directory."]);
  }
  const names = await port.listWorktreeDirs(dir);
  const stdout: string[] = [];
  const stderr: string[] = [];
  for (const name of names) {
    const res = await removeOne(port, repoRoot, name);
    stdout.push(...res.stdout);
    stderr.push(...res.stderr);
  }
  await port.pruneWorktrees(repoRoot);
  await port.removeDirIfEmpty(dir);
  stdout.push("", `✓ Cleaned up ${names.length} worktrees`);
  return out(stdout, stderr, 0);
}

export async function runWorktreeAction(
  port: AgentWorktreePort,
  action: Exclude<WorktreeAction, { readonly kind: "help" }>,
): Promise<WorktreeOutput> {
  const rootResult = await port.repoRoot();
  if (!rootResult.ok) return out([], ["✗ Not inside a git repository."], 1);
  const repoRoot = rootResult.value;
  switch (action.kind) {
    case "create":
      return createOne(port, repoRoot, action.name, action.branch);
    case "list": {
      const { entries } = await collectEntries(port, repoRoot, false);
      return out([renderWorktreeList(entries)]);
    }
    case "sync":
      return syncOne(port, repoRoot, action.name);
    case "sync-all":
      return syncAll(port, repoRoot);
    case "merge":
      return mergeOne(port, repoRoot, action.name);
    case "merge-all":
      return mergeAll(port, repoRoot);
    case "remove":
      return removeOne(port, repoRoot, action.name);
    case "cleanup":
      return cleanupAll(port, repoRoot);
    case "status": {
      const { mainBranch, entries } = await collectEntries(port, repoRoot, true);
      return out([renderWorktreeStatus(mainBranch, entries)]);
    }
  }
}
