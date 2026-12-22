import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import type { FixRunOptions } from "../../contexts/orchestration";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { buildFixPort } from "./fs-fix-port";

const OPTS: FixRunOptions = {
  goal: "fix the login; rm -rf /",
  template: "fast",
  model: "opus",
  effort: "high",
  fallbackModel: "sonnet",
  branchPrefix: "fix/",
  repos: [],
  reposFrom: null,
  maxParallel: 1,
  dryRun: false,
};

let world: AdapterWorld;
const port = (env: Record<string, string> = {}) =>
  buildFixPort({ HOME: world.env.home, ...env }, world.durability, world.runner, "/src/sw");

beforeEach(() => {
  world = adapterWorld();
});
afterEach(() => world.env.cleanup());

describe("the pipeline of one repository", () => {
  test("runs on a branch of its own from the default branch, with the goal as one word", async () => {
    world.state.answer = ({ argv }) =>
      argv.includes("symbolic-ref")
        ? { stdout: "refs/remotes/origin/trunk\n" }
        : { stdout: argv.includes("pipeline") ? "PR: https://github.com/a/b/pull/1" : "" };
    const done = await port().runRepoPipeline("/repo", "fix/login", OPTS);
    expect(done).toMatchObject({ ok: true, logOutput: "PR: https://github.com/a/b/pull/1" });
    expect(world.typed()[1]).toBe("git checkout -b fix/login origin/trunk");
    const pipeline = world.ran[2];
    expect(pipeline?.argv.slice(0, 5)).toEqual([
      "/src/sw/scripts/sw",
      "pipeline",
      "start",
      "--goal",
      OPTS.goal,
    ]);
    expect(world.typed()[2]).toEndWith("--model opus --effort high --fallback-model sonnet");
    // A build with its reviews takes hours, not minutes.
    expect(pipeline?.timeoutMs).toBeGreaterThanOrEqual(3_600_000);
  });

  test("starts from the local branch when the remote does not have it", async () => {
    world.state.answer = ({ argv }) => ({
      exitCode: argv.includes("symbolic-ref") || argv.includes("origin/main") ? 1 : 0,
    });
    expect((await port().runRepoPipeline("/repo", "fix/login", OPTS)).ok).toBe(true);
    expect(world.typed()[2]).toBe("git checkout -b fix/login main");
  });

  test("does not start when the branch cannot be made", async () => {
    world.state.answer = ({ argv }) =>
      argv.includes("checkout") ? { exitCode: 128, stderr: "a branch named that exists\n" } : {};
    const done = await port().runRepoPipeline("/repo", "fix/login", OPTS);
    expect(done.ok).toBe(false);
    expect(done.logOutput).toBe("Cannot create the branch fix/login: a branch named that exists");
    expect(world.typed().filter((line) => line.includes("pipeline"))).toEqual([]);
  });

  test("uses the installed shipwright when there is one, and reports a failed run", async () => {
    const bin = world.file("bin/shipwright", "#!/bin/sh\n", 0o755);
    world.state.answer = ({ argv }) =>
      argv[0] === bin ? { exitCode: 1, stdout: "out", stderr: "err" } : {};
    const fix = port({ PATH: `:${world.path("nothing")}:${world.path("bin")}` });
    expect(await fix.runRepoPipeline("/repo", "b", OPTS)).toMatchObject({
      ok: false,
      logOutput: "out\nerr",
    });
  });
});

describe("the files of a session", () => {
  test("the newest session comes first, and other files are not sessions", () => {
    const fix = port();
    expect(fix.homeDir()).toBe(world.env.home);
    expect(fix.listSessionStateFiles()).toEqual([]);
    fix.writeStateFile(`${fix.fixDir()}/fix-1.json`, "{}");
    fix.writeStateFile(`${fix.fixDir()}/fix-2.json`, "{}");
    fix.writeRepoLog(`${fix.fixDir()}/fix-logs/a.log`, "log");
    expect(fix.listSessionStateFiles().map((f) => f.split("/").at(-1))).toEqual([
      "fix-2.json",
      "fix-1.json",
    ]);
    expect(fix.readTextFile(`${fix.fixDir()}/fix-logs/a.log`)).toBe("log");
    expect(fix.readTextFile(`${fix.fixDir()}/none`)).toBeNull();
    expect(fix.readTextFile(fix.fixDir())).toBeNull();
  });

  test("only a folder with .git is a repository", () => {
    mkdirSync(world.path("repo/.git"), { recursive: true });
    port().ensureDir(world.path("plain"));
    expect(port().isGitRepo(world.path("repo"))).toBe(true);
    expect(port().isGitRepo(world.path("plain"))).toBe(false);
    expect(port().dirExists(world.path("none"))).toBe(false);
  });

  test("an event goes to the file and to the journal", async () => {
    await port().emitEventLine("fix.started", { repos: 2 }, '{"type":"fix.started"}\n');
    expect(readFileSync(`${world.env.stateDir}/events.jsonl`, "utf8")).toContain("fix.started");
    const entries = await world.durability.journal.read("fix-events");
    expect(entries.ok && entries.value.map((e) => [e.type, e.data])).toEqual([
      ["fix.started", { repos: 2 }],
    ]);
    expect(port().nowIso()).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(port().nowEpoch()).toBeGreaterThan(1_700_000_000);
  });
});
