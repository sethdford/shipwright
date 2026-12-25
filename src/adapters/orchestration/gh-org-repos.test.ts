import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { ok } from "../../shared/kernel/result";
import { createFakeDaemonPorts } from "../../testing/fake-daemon-ports";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { inFolder } from "../process/in-folder";
import { GhOrgRepos } from "./gh-org-repos";

const PROC_ENV = { PATH: "/usr/local/bin:/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null" };
let env: TestEnv | undefined;
afterEach(() => env?.cleanup());

const answer = (stdout: string, exitCode = 0, stderr = "") => ({
  ...{ exitCode, stdout, stderr },
  timedOut: false,
});

/** Repositories whose `gh` clones the folder `origin`, or fails while `broken` is set. */
async function repositories() {
  env = createTestEnv();
  const { root, stateDir } = env;
  const origin = join(root, "origin");
  const real = new BunProcessRunner();
  const git = (...args: string[]) =>
    real.run({ argv: ["git", ...args], env: PROC_ENV, timeoutMs: 20_000 });
  await git("init", "-q", "-b", "trunk", origin);
  const as = ["-c", "user.name=t", "-c", "user.email=t@t"];
  await git("-C", origin, ...as, "commit", "-q", "--allow-empty", "-m", "init");
  const world = { broken: false, asked: [] as string[] };
  const runner: ProcessRunner = {
    run: async (request) => {
      const [program, topic, , , target = ""] = request.argv;
      if (program !== "gh") return real.run({ ...request, env: PROC_ENV });
      world.asked.push(request.argv.join(" "));
      if (topic === "search") {
        const names = ["Acme/API", "acme/web", "Acme/API"];
        const found = names.map((nameWithOwner) => ({ repository: { nameWithOwner } }));
        return answer(JSON.stringify(found));
      }
      if (!world.broken) return git("clone", "-q", origin, target);
      mkdirSync(target);
      writeFileSync(join(target, "half"), "");
      return answer("", 1, "no access\n");
    },
  };
  const made: string[] = [];
  const repos = new GhOrgRepos(runner, stateDir, (repo, clone) => {
    made.push(`${repo} ${existsSync(join(clone, ".git"))}`);
    return createFakeDaemonPorts().ports;
  });
  return { world, repos, made };
}

test("one search names each repository with work once", async () => {
  const { repos, world } = await repositories();
  expect(await repos.withWork("acme", "ship")).toEqual(ok(["acme/api", "acme/web"]));
  expect(world.asked).toHaveLength(1);
  expect(world.asked[0]).toContain("--owner acme --label ship --state open --archived=false");
});

test("clones a repository once, and works from its default branch", async () => {
  const { repos, world, made } = await repositories();
  expect(await repos.cloned("Acme")).toEqual([]);
  const opened = await repos.open("acme/api");
  expect(opened.ok && opened.value.baseBranch).toBe("trunk");
  expect((await repos.open("acme/api")).ok).toBe(true);
  expect(world.asked).toHaveLength(1);
  expect(made).toEqual(["acme/api true", "acme/api true"]);
  expect(await repos.cloned("Acme")).toEqual(["acme/api"]);
});

test("a clone that was cut off does not count, and is made again", async () => {
  const { repos, world } = await repositories();
  world.broken = true;
  const failed = await repos.open("acme/api");
  expect(!failed.ok && failed.error.message).toBe("no access");
  expect(await repos.cloned("acme")).toEqual([]);
  world.broken = false;
  expect((await repos.open("acme/api")).ok).toBe(true);
});

test("a program runs in the folder unless the request names another", async () => {
  const seen: (string | undefined)[] = [];
  const runner: ProcessRunner = {
    run: async ({ cwd }) => {
      seen.push(cwd);
      return answer("");
    },
  };
  const request = { argv: ["true"], timeoutMs: 1 };
  await inFolder(runner, "/a").run(request);
  await inFolder(runner, "/a").run({ ...request, cwd: "/b" });
  await inFolder(runner).run(request);
  expect(seen).toEqual(["/a", "/b", undefined]);
});
