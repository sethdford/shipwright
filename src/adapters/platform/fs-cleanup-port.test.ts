import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, utimesSync } from "node:fs";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { commitAll, gitIn, isolatedRunner } from "../../testing/git-fixture";
import { FsCleanupPort } from "./fs-cleanup-port";

describe("cleanup in a real repository", () => {
  let world: AdapterWorld;
  let port: FsCleanupPort;

  beforeAll(async () => {
    world = adapterWorld();
    const runner = isolatedRunner(() => world.env);
    const repo = world.path("repo");
    world.file("repo/a.txt", "a");
    world.file("repo/.gitignore", ".claude\n");
    await gitIn(runner, repo, "init", "-q", "-b", "main");
    await commitAll(runner, repo, "one");
    await gitIn(runner, repo, "branch", "pipeline/old");
    await gitIn(runner, repo, "branch", "feature/mine");
    await gitIn(runner, repo, "worktree", "add", "-q", "-b", "daemon/issue-7", "../daemon-issue-7");
    mkdirSync(world.path("repo/sub"));
    port = new FsCleanupPort(runner, { HOME: world.env.home }, () => world.path("repo/sub"));
  });
  afterAll(() => world.env.cleanup());

  test("only branches of runs whose checkout is gone are left over", async () => {
    const found = await port.listOrphanedBranches();
    expect(found.inGitRepo).toBe(true);
    expect(found.orphaned).toContain("pipeline/old");
    expect(found.orphaned).not.toContain("feature/mine");
    expect(await port.deleteBranch("pipeline/old")).toBe(true);
    expect(await port.deleteBranch("pipeline/old")).toBe(false);
    expect((await port.listOrphanedBranches()).orphaned).not.toContain("pipeline/old");
  });

  test("works on the files of the repository, also from a folder inside it", async () => {
    expect(await port.inspectArtifacts()).toMatchObject({ exists: false, fileCount: 0 });
    expect(await port.inspectCheckpoints()).toEqual({ exists: false, fileCount: 0 });
    expect(await port.removeCheckpoints()).toBe(false);
    expect(await port.readPipelineState()).toBeNull();
    const dir = "repo/.claude/pipeline-artifacts";
    const kept = world.file(`${dir}/checkpoints/notes.md`, "");
    world.file(`${dir}/checkpoints/build-checkpoint.json`, "{}");
    world.file(`${dir}/plan.md`, "plan");
    world.file("repo/.claude/pipeline-state.md", "status: failed");
    const artifacts = await port.inspectArtifacts();
    expect(artifacts).toMatchObject({ exists: true, fileCount: 3 });
    expect(artifacts.sizeHuman).toMatch(/^\d/);
    expect(await port.inspectCheckpoints()).toEqual({ exists: true, fileCount: 1 });
    expect(await port.removeCheckpoints()).toBe(true);
    expect(await port.inspectCheckpoints()).toEqual({ exists: true, fileCount: 0 });
    expect(existsSync(kept)).toBe(true);
    expect(await port.clearArtifacts()).toBe(true);
    expect(await port.inspectArtifacts()).toMatchObject({ exists: true, fileCount: 0 });
    expect(await port.readPipelineState()).toBe("status: failed");
    expect(await port.removePipelineState()).toBe(true);
    expect(await port.removePipelineState()).toBe(false);
  });
});

describe("cleanup of the home folder", () => {
  let world: AdapterWorld;
  const port = (env: Record<string, string> = {}) =>
    new FsCleanupPort(world.runner, { HOME: world.env.home, ...env }, () => world.path("none"));

  beforeEach(() => {
    world?.env.cleanup();
    world = adapterWorld();
  });
  afterAll(() => world.env.cleanup());

  test("counts the files of each team, however deep, and the tasks", async () => {
    expect(await port().listTeamDirs()).toBeNull();
    world.file("home/.claude/teams/a/x/y.txt", "");
    world.file("home/.claude/teams/a/z.txt", "");
    world.file("home/.claude/teams/loose.txt", "");
    world.file("home/.claude/tasks/a/1.json", "{}");
    world.file("home/.claude/tasks/a/note.txt", "");
    const path = `${world.env.home}/.claude/teams/a`;
    expect(await port().listTeamDirs()).toEqual([{ name: "a", path, count: 2 }]);
    expect((await port().listTaskDirs())?.[0]?.count).toBe(1);
    expect(await port().removeDir(path)).toBe(true);
    expect(await port().listTeamDirs()).toEqual([]);
  });

  test("a heartbeat is old after an hour, or after the time that is set", async () => {
    expect(await port().heartbeatStaleSeconds()).toBe(3600);
    expect(await port({ SW_HEARTBEAT_STALE_SECONDS: "60" }).heartbeatStaleSeconds()).toBe(60);
    expect(await port({ SW_HEARTBEAT_STALE_SECONDS: "-1" }).heartbeatStaleSeconds()).toBe(3600);
    expect(await port().listStaleHeartbeats(60)).toBeNull();
    const dir = "home/.shipwright/heartbeats";
    const old = world.file(`${dir}/old.json`, "{}");
    world.file(`${dir}/new.json`, "{}");
    world.file(`${dir}/other.txt`, "");
    mkdirSync(world.path(dir, "folder.json"));
    const before = Date.now() / 1000 - 500;
    utimesSync(old, before, before);
    const stale = await port().listStaleHeartbeats(60);
    expect(stale?.map((h) => [h.name, h.path])).toEqual([["old", old]]);
    expect(stale?.[0]?.ageSeconds).toBeGreaterThanOrEqual(500);
  });

  test("finds the windows of Claude, and outside a repository no branches", async () => {
    world.state.answer = () => ({ stdout: "main:1 claude-a\nmain:2 editor\nclaude\n\n" });
    expect(await port().listClaudeWindows()).toEqual([{ target: "main:1", name: "claude-a" }]);
    expect(await port().killWindow("main:1")).toBe(true);
    world.state.answer = () => ({ exitCode: 1 });
    expect(await port().listClaudeWindows()).toEqual([]);
    expect(await port().listOrphanedBranches()).toEqual({ inGitRepo: false, orphaned: [] });
    world.state.answer = () => {
      throw new Error("no such program");
    };
    expect(await port().killWindow("main:1")).toBe(false);
  });
});
