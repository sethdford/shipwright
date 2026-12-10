import { expect, test } from "bun:test";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { measureSurvival } from "../../contexts/quality";
import { FakeProcessRunner, type ScriptedCall } from "../../testing/fake-process-runner";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GitSurvivalSource } from "./git-survival-source";

const MERGE = "abc1234def";
const SNAP = "fedcba98765";
const AT = Date.UTC(2026, 9, 1);
const H = 86_400_000;
const STAMP = `@${Math.floor((AT + H) / 1000)}`;
const G = ["git", "-c", "core.quotePath=false"];
const DIFF = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -0,0 +1 @@\n+const kept = 1;\n";
const okRun = (stdout = ""): ScriptedCall["result"] => ({ exitCode: 0, stdout, stderr: "" });
const fail: ScriptedCall["result"] = { exitCode: 1, stdout: "", stderr: "no" };
type Over = Partial<
  Record<"cat" | "snap" | "past" | "ancestor" | "show" | "renames", ScriptedCall["result"]>
>;

function script(over: Over = {}): ScriptedCall[] {
  const revList = [...G, "rev-list", "-1", "--first-parent"];
  return [
    {
      prefix: [...G, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/HEAD"],
      result: okRun(),
    },
    { prefix: [...G, "cat-file"], result: over.cat ?? okRun() },
    { prefix: [...revList, `--before=${STAMP}`], result: over.snap ?? okRun(`${SNAP}\n`) },
    { prefix: [...revList, `--since=${STAMP}`], result: over.past ?? okRun("1234567\n") },
    { prefix: [...G, "merge-base"], result: over.ancestor ?? okRun() },
    { prefix: [...G, "diff", "-U0"], result: okRun(DIFF) },
    { prefix: [...G, "diff", "--name-status"], result: over.renames ?? okRun("") },
    { prefix: [...G, "show"], result: over.show ?? okRun("const kept = 1;\n") },
  ];
}
const read = (over: Over = {}) =>
  new GitSurvivalSource(new FakeProcessRunner(script(over)), "/r").read(MERGE, AT, H);

test("reads the merge's added lines and each file at the horizon commit with textconv/ext-diff disabled", async () => {
  const fake = new FakeProcessRunner(script());
  const r = await new GitSurvivalSource(fake, "/repo").read(MERGE, AT, H);
  if (!r.ok || r.value === null) throw new Error("expected input");
  expect(r.value.added.get("a.ts")).toEqual(["const kept = 1;"]);
  expect(r.value.later.get("a.ts")).toBe("const kept = 1;\n");
  const diffCall = fake.calls.find((c) => c.argv.includes("diff"));
  expect(diffCall?.argv).toContain("--no-textconv");
  expect(diffCall?.argv).toContain("--no-ext-diff");
  expect(fake.calls.at(-1)?.argv).toEqual([...G, "show", `${SNAP}:a.ts`]);
  expect(fake.calls.every((c) => c.cwd === "/repo")).toBe(true);
});

test("a file gone at the horizon reads as null", async () => {
  const r = await read({ show: fail });
  expect(r.ok && r.value?.later.get("a.ts")).toBeNull();
});

test("a PR whose file was later renamed keeps its surviving lines (#8806)", async () => {
  const env = createTestEnv();
  try {
    const repo = join(env.root, "repo");
    mkdirSync(repo, { recursive: true });
    const runner = new BunProcessRunner();
    const gitEnv = {
      PATH: "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin",
      HOME: env.home,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const commit = async (msg: string, epochSec: number) => {
      const stamp = `${epochSec} +0000`;
      const r = await runner.run({
        argv: ["git", "commit", "-q", "-m", msg],
        cwd: repo,
        env: { ...gitEnv, GIT_AUTHOR_DATE: stamp, GIT_COMMITTER_DATE: stamp },
        timeoutMs: 10_000,
      });
      expect(r.exitCode).toBe(0);
    };
    const git = async (...args: string[]) => {
      const r = await runner.run({
        argv: ["git", ...args],
        cwd: repo,
        env: gitEnv,
        timeoutMs: 10_000,
      });
      expect(r.exitCode).toBe(0);
      return r.stdout.trim();
    };
    await git("init", "-q", "-b", "main");
    await git("config", "user.email", "t@t.invalid");
    await git("config", "user.name", "t");
    writeFileSync(join(repo, "README.md"), "init\n");
    await git("add", ".");
    await commit("base", 1_700_000_000);

    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(
      join(repo, "src/old.ts"),
      "export const alpha = 1;\nexport const beta = 2;\nexport const gamma = 3;\n",
    );
    await git("add", ".");
    await commit("merge pr", 1_700_100_000);
    const mergeSha = await git("rev-parse", "HEAD");

    renameSync(join(repo, "src/old.ts"), join(repo, "src/new.ts"));
    await git("add", "-A");
    await commit("rename file", 1_700_200_000);

    writeFileSync(join(repo, "README.md"), "after horizon\n");
    await git("add", ".");
    await commit("past horizon", 1_700_400_000);

    const res = await new GitSurvivalSource(runner, repo).read(
      mergeSha,
      1_700_100_000 * 1000,
      200_000 * 1000,
    );
    expect(res.ok).toBe(true);
    if (!res.ok || res.value === null) throw new Error("expected survival input");
    const sample = measureSurvival(res.value);
    expect(sample).toEqual({ added: 3, kept: 3, rate: 1 });
  } finally {
    env.cleanup();
  }
});

test("missing history is null, not an error: unknown merge, no horizon commit, not an ancestor, clone not fetched past the horizon", async () => {
  for (const over of [{ cat: fail }, { snap: okRun("") }, { ancestor: fail }, { past: okRun("") }])
    expect(await read(over)).toEqual({ ok: true, value: null });
});

test("refuses a merge sha that is not a commit id, before running git", async () => {
  const fake = new FakeProcessRunner(script());
  expect((await new GitSurvivalSource(fake, "/r").read("--output=x", 0, 1)).ok).toBe(false);
  expect(fake.calls).toHaveLength(0);
});
