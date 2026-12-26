/**
 * Two issues change the same lines: the first PR is merged, so the second conflicts with the base
 * (ADR-0049). Real git, real patch handoff; the agent and GitHub are scripted.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitBaseMerge } from "../adapters/delivery/git-base-merge";
import { ScriptPatchHandoff } from "../adapters/delivery/git-patch-handoff";
import { GitPipelineOps } from "../adapters/delivery/git-pipeline-ops";
import { BunProcessRunner } from "../adapters/process/bun-process-runner";
import type { PipelinePorts } from "../contexts/delivery";
import { openBranch } from "../contexts/delivery/application/pipeline-branch";
import { judgeMerge, runMergeStage } from "../contexts/delivery/application/pipeline-stage-merge";
import { runStewardStage } from "../contexts/delivery/application/pipeline-stage-steward";
import { resolveBaseConflict } from "../contexts/delivery/application/pipeline-steward-rounds";
import type { PipelineState } from "../contexts/delivery/domain/pipeline-types";
import { err, ok } from "../shared/kernel/result";
import { createInMemoryDurability } from "./in-memory-durability";
import { createTestEnv, type TestEnv } from "./test-env";

const PROC_ENV = { PATH: "/usr/local/bin:/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null" };
const SCRIPTS = join(import.meta.dir, "..", "..", "scripts");
const BRANCH = "feat/second";
const RESOLVED = "export const LIMIT = 20;\nexport const NAME = 'second';\n";

let env: TestEnv;
let repo: string;
let origin: string;

const vars = () => ({ ...PROC_ENV, HOME: env.home });

function git(cwd: string, ...args: string[]): string {
  const id = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  const r = Bun.spawnSync(["git", ...id, ...args], { cwd, env: vars() });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
}

function commit(cwd: string, path: string, text: string | null): void {
  if (text === null) rmSync(join(cwd, path));
  else writeFileSync(join(cwd, path), text);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", `change ${path}`);
}

/** Another PR lands on origin's main; the pipeline's checkout does not know about it. */
function mergeElsewhere(path: string, text: string | null): void {
  const other = join(env.root, `other-${Bun.randomUUIDv7()}`);
  git(env.root, "clone", "-q", "-b", "main", origin, other);
  commit(other, path, text);
  git(other, "push", "-q", "origin", "main");
}

beforeEach(() => {
  env = createTestEnv();
  repo = join(env.root, "repo");
  origin = join(env.root, "origin.git");
  mkdirSync(repo);
  git(env.root, "init", "-q", "--bare", "-b", "main", origin);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "limits.ts"), "export const LIMIT = 10;\nexport const NAME = 'a';\n");
  commit(repo, "other.ts", "export {};\n");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main");
  git(repo, "checkout", "-qb", BRANCH);
  commit(repo, "limits.ts", "export const LIMIT = 10;\nexport const NAME = 'second';\n");
  git(repo, "push", "-q", "origin", BRANCH);
});
afterEach(() => env.cleanup());

const remoteHead = () => git(origin, "rev-parse", BRANCH);

/** What GitHub answers: a PR conflicts while its branch does not merge into main. */
function conflictsOnGithub(): boolean {
  const args = ["git", "merge-tree", "--write-tree", "main", BRANCH];
  return Bun.spawnSync(args, { cwd: origin, env: vars() }).exitCode === 1;
}

/** GitHub shows the PR merged once the merge call went through; the merge stage reads it back. */
let mergedOnGithub = false;

function reader() {
  return {
    self: async () => ok("shipwright[bot]"),
    pull: async (n: number) =>
      ok({
        ...{
          number: n,
          state: mergedOnGithub ? ("merged" as const) : ("open" as const),
          headSha: remoteHead(),
          headRef: BRANCH,
        },
        baseSha: git(origin, "rev-parse", "main"),
        crossRepository: false,
        conflicts: conflictsOnGithub(),
      }),
    // GitHub starts no pull request checks on a PR that conflicts.
    checkRuns: async () =>
      ok(
        conflictsOnGithub()
          ? []
          : [{ name: "test", status: "completed", conclusion: "success", jobId: 1 }],
      ),
    permission: async () => ok("read"),
    jobLog: async () => ok(""),
    comments: async () => ok([]),
  };
}

function world(agent: (clone: string) => void, over: Record<string, unknown> = {}) {
  let clock = 1_700_000_000_000;
  mergedOnGithub = false;
  const seen = { goals: [] as string[], keys: [] as string[], merges: 0, comments: 0 };
  const journal = { append: async () => ok(1) };
  const runner = new BunProcessRunner();
  const ports = {
    durability: { journal },
    git: new GitPipelineOps(runner, vars()),
    baseMerge: new GitBaseMerge(runner, vars()),
    handoff: new ScriptPatchHandoff(runner, vars(), SCRIPTS),
    steward: { reader: reader(), queue: createInMemoryDurability(() => 0).queue },
    artifacts: {
      read: async () => err({ kind: "not_found", message: "none" }),
      write: async () => ok(undefined),
    },
    loopRunner: {
      runBuildLoop: async (req: { repoDir: string; goal: string }) => {
        seen.goals.push(req.goal);
        agent(req.repoDir);
        return ok({ output: "", costUsd: 0.5 });
      },
    },
    githubWriter: {
      pushBranch: async (_f: unknown, key: string, dir: string, branch: string) => {
        if (!seen.keys.includes(key)) git(dir, "push", "-q", "origin", `HEAD:${branch}`);
        seen.keys.push(key);
        return ok("done");
      },
      mergePullRequestSquash: async () => {
        seen.merges++;
        mergedOnGithub = true;
        return ok("done");
      },
      commentOnIssue: async () => {
        seen.comments++;
        return ok("done");
      },
    },
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
    ...over,
  } as unknown as PipelinePorts;
  const emitted: string[] = [];
  const ctx = {
    repoRoot: repo,
    opts: { noGithub: false, ciMode: true, model: "opus", testCmd: "true" },
    fence: { workId: "w", epoch: 1 },
    ports,
    emit: (l: string) => emitted.push(l),
  } as never;
  return { ctx, seen, emitted };
}

const state = (over: Partial<PipelineState> = {}) =>
  ({
    ...{
      runId: "run-1",
      stages: [],
      goal: "Rename it",
      baseBranch: "main",
      branch: BRANCH,
      issueLabels: [],
      costUsd: 0,
    },
    prUrl: "https://github.com/o/r/pull/42",
    ...over,
  }) as unknown as PipelineState;

const resolve = (clone: string) => writeFileSync(join(clone, "limits.ts"), RESOLVED);

describe("a PR that conflicts with its base", () => {
  test("gets the conflict resolved in one merge commit, and never holds markers", async () => {
    mergeElsewhere("limits.ts", "export const LIMIT = 20;\nexport const NAME = 'b';\n");
    let given = "";
    const { ctx, seen } = world((clone) => {
      given = readFileSync(join(clone, "limits.ts"), "utf8");
      resolve(clone);
    });
    const before = remoteHead();
    const r = await runStewardStage(state(), ctx);

    expect(r).toMatchObject({ ok: true, value: { updates: { stewardDone: true }, costUsd: 0.5 } });
    expect(given).toContain("<<<<<<< HEAD\n");
    expect(given).toContain("||||||| ");
    expect(seen.goals).toHaveLength(1);
    expect(seen.goals[0]).toContain("limits.ts");
    expect(conflictsOnGithub()).toBe(false);
    expect(git(origin, "show", `${BRANCH}:limits.ts`)).toBe(RESOLVED.trim());
    const parents = [before, git(origin, "rev-parse", "main")].join(" ");
    expect(git(origin, "log", "-1", "--format=%P", BRANCH)).toBe(parents);
    expect(readFileSync(join(repo, "limits.ts"), "utf8")).toBe(RESOLVED);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
  });

  test("stays open and unchanged when the agent leaves a marker or changes nothing", async () => {
    mergeElsewhere("limits.ts", "export const LIMIT = 20;\nexport const NAME = 'b';\n");
    const before = remoteHead();
    const half = world((clone) =>
      writeFileSync(join(clone, "limits.ts"), "<<<<<<< HEAD\nexport const LIMIT = 1;\n"),
    );
    const left = await runStewardStage(state(), half.ctx);
    expect(!left.ok && left.error.message).toContain("conflict markers are left in limits.ts");
    expect(left).toMatchObject({ error: { usage: { costUsd: 0.5 } } });
    const none = await runStewardStage(state(), world(() => {}).ctx);
    expect(!none.ok && none.error.message).toContain("no change");
    expect(remoteHead()).toBe(before);
    expect(git(repo, "rev-parse", "HEAD")).toBe(before);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  test("waits for a person, without paying an agent, when one side deleted the file", async () => {
    mergeElsewhere("limits.ts", null);
    const { ctx, seen } = world(resolve);
    const r = await runStewardStage(state(), ctx);
    expect(!r.ok && r.error.message).toContain("a person must resolve the conflict");
    expect(seen.goals).toEqual([]);
  });

  test("a protected file is refused by the patch judge", async () => {
    mergeElsewhere("limits.ts", "export const LIMIT = 20;\nexport const NAME = 'b';\n");
    const { ctx } = world((clone) => {
      resolve(clone);
      mkdirSync(join(clone, ".github", "workflows"), { recursive: true });
      writeFileSync(join(clone, ".github", "workflows", "x.yml"), "on: push\n");
    });
    const before = remoteHead();
    const r = await runStewardStage(state(), ctx);
    expect(!r.ok && r.error.message).toContain("protected path");
    expect(remoteHead()).toBe(before);
  });

  test("without a way to merge the base the steward stops instead of calling it green", async () => {
    mergeElsewhere("limits.ts", "export const LIMIT = 20;\nexport const NAME = 'b';\n");
    const r = await runStewardStage(state(), world(resolve, { baseMerge: undefined }).ctx);
    expect(!r.ok && r.error.message).toContain("the PR conflicts with its base branch");
  });
});

describe("the base moves right before the merge", () => {
  test("the steward resolves it, and an approval of the old commit no longer counts", async () => {
    mergeElsewhere("limits.ts", "export const LIMIT = 20;\nexport const NAME = 'b';\n");
    const receipt = JSON.stringify({ commitSha: remoteHead(), verification: {} });
    const artifacts = { read: async () => ok(receipt), write: async () => ok(undefined) };
    const { ctx, seen, emitted } = world(resolve, { artifacts });
    const r = await runMergeStage(state({ stewardDone: true, approvedStage: "merge" }), ctx);
    expect(r).toMatchObject({ ok: true, value: { needsApproval: true, costUsd: 0.5 } });
    expect(seen).toMatchObject({ merges: 0, comments: 1 });
    expect(emitted.join()).toContain("an agent resolved a conflict with main in this change");
    expect(conflictsOnGithub()).toBe(false);
  });

  test("other merge failures are not sent back to the steward", async () => {
    const { ctx, seen } = world(resolve);
    const r = await runMergeStage(state({ stewardDone: true, approvedStage: "merge" }), ctx);
    expect(r.ok).toBe(true);
    expect(seen).toMatchObject({ merges: 1, goals: [] });
  });
});

describe("a new run on the branch of an earlier one", () => {
  test("starts from the current base, and the change stays only its own", async () => {
    mergeElsewhere("other.ts", "export const other = 1;\n");
    git(repo, "checkout", "-q", "main");
    const { ctx, emitted } = world(() => {});
    expect((await openBranch(ctx, BRANCH, "main")).ok).toBe(true);
    expect(emitted.join()).toContain("brought up to date");
    expect(readFileSync(join(repo, "other.ts"), "utf8")).toBe("export const other = 1;\n");
    const ops = new GitPipelineOps(new BunProcessRunner(), vars());
    expect(await ops.resolveBase(repo, "main")).toBe("origin/main");
    expect(await ops.changedFiles(repo, "main")).toEqual(["limits.ts"]);
  });

  test("continues as it is when the base conflicts, and leaves a new branch alone", async () => {
    mergeElsewhere("limits.ts", "export const LIMIT = 20;\nexport const NAME = 'b';\n");
    const head = git(repo, "rev-parse", "HEAD");
    git(repo, "checkout", "-q", "main");
    const { ctx, emitted } = world(() => {});
    expect((await openBranch(ctx, BRANCH, "main")).ok).toBe(true);
    expect(emitted.join()).toContain("the build stage resolves that first");
    expect(git(repo, "rev-parse", "HEAD")).toBe(head);
    expect((await openBranch(ctx, "feat/new", "main")).ok).toBe(true);
    expect(emitted).toHaveLength(1);
  });
});

describe("a retry on a branch that conflicts with the base", () => {
  test("resolves the conflict before it builds again", async () => {
    mergeElsewhere("limits.ts", "export const LIMIT = 20;\nexport const NAME = 'b';\n");
    const { ctx, seen } = world(resolve);
    expect(await resolveBaseConflict(state(), ctx)).toMatchObject({ costUsd: 0.5 });
    expect(seen.goals).toHaveLength(1);
    expect(readFileSync(join(repo, "limits.ts"), "utf8")).toBe(RESOLVED);
    const verdict = await judgeMerge(state(), git(repo, "rev-parse", "HEAD"), ctx);
    expect(verdict).toEqual({
      allowed: false,
      reasons: ["an agent resolved a conflict with main in this change"],
    });
    expect(await resolveBaseConflict(state(), ctx)).toEqual({});
    expect(seen.goals).toHaveLength(1);
  });

  test("builds without the base's commits when the agent cannot resolve it", async () => {
    mergeElsewhere("limits.ts", "export const LIMIT = 20;\nexport const NAME = 'b';\n");
    const head = git(repo, "rev-parse", "HEAD");
    const { ctx, emitted } = world(() => {});
    expect(await resolveBaseConflict(state(), ctx)).toMatchObject({ costUsd: 0.5 });
    expect(emitted.join()).toContain("Going on without the new commits of main");
    expect(git(repo, "rev-parse", "HEAD")).toBe(head);
  });
});

describe("GitBaseMerge", () => {
  test("knows a branch with a resolved conflict from one that merged cleanly", async () => {
    const merge = new GitBaseMerge(new BunProcessRunner(), vars());
    expect(await merge.holdsResolvedConflict(repo, "main")).toBe(false);
    expect(await merge.holdsResolvedConflict(repo, "no-such-base")).toBe(true);
    mergeElsewhere("other.ts", "export const other = 1;\n");
    const clean = await merge.merge(repo, "main");
    if (!clean.ok || clean.value.kind !== "clean") throw new Error("expected a clean merge");
    await merge.advance(repo, clean.value.commit);
    expect(await merge.holdsResolvedConflict(repo, "main")).toBe(false);
  });

  test("says when there is nothing to do, and moves a branch without own work forward", async () => {
    const port = new GitBaseMerge(new BunProcessRunner(), vars());
    expect(await port.merge(repo, "main")).toEqual(ok({ kind: "current" }));
    mergeElsewhere("other.ts", "export const other = 1;\n");
    git(repo, "checkout", "-q", "main");
    const tip = git(origin, "rev-parse", "main");
    expect(await port.merge(repo, "main")).toEqual(ok({ kind: "clean", commit: tip }));
  });

  test("fails closed on a bad branch name, an unreachable origin and a move that is not forward", async () => {
    const port = new GitBaseMerge(new BunProcessRunner(), vars());
    expect((await port.merge(repo, "--upload-pack=x")).ok).toBe(false);
    expect((await port.advance(repo, "0".repeat(40))).ok).toBe(false);
    expect((await port.openDraft(repo, "0".repeat(40))).ok).toBe(false);
    git(repo, "remote", "set-url", "origin", join(env.root, "gone.git"));
    const r = await port.merge(repo, "main");
    expect(!r.ok && r.error.message).toContain("cannot fetch main from origin");
    git(repo, "remote", "remove", "origin");
    expect((await port.merge(repo, "main")).ok).toBe(true);
    expect((await port.merge(repo, "nope")).ok).toBe(false);
    expect(existsSync(join(repo, "limits.ts"))).toBe(true);
  });
});
