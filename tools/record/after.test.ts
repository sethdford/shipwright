import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FollowedMerge, MergeHistory } from "../../src/contexts/delivery";
import { gitIn, isolatedRunner } from "../../src/testing/git-fixture";
import { createTestEnv, type TestEnv } from "../../src/testing/test-env";
import { badSign, followMerges, type Git, lossesOf, type Merged, pullOf } from "./after";
import { tallyAfter, uniqueMerges, withAfter } from "./after-summary";
import { afterWords } from "./after-words";
import { buildRecord, renderMarkdown } from "./summary";

const START = Date.parse("2027-01-01T00:00:00Z");
const day = (n: number) => new Date(START + n * 86_400_000).toISOString();
const lines = (word: string, n: number) =>
  `${Array.from({ length: n }, (_, i) => `export const ${word}${i} = ${i};`).join("\n")}\n`;

let env: TestEnv;
let history: MergeHistory;
const runner = isolatedRunner(() => env);
const git: Git = (args, stdin) => runner.run({ argv: ["git", ...args], cwd: env.root, stdin });

/** One change on main, merged on that day. */
async function change(title: string, on: number, files: Record<string, string>, body = "") {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(env.root, path)), { recursive: true });
    writeFileSync(join(env.root, path), text);
  }
  await gitIn(runner, env.root, "add", "-A", "--", ".", ":!home");
  const who = ["-c", "user.name=t", "-c", "user.email=t@t"];
  const at = day(on);
  const r = await runner.run({
    argv: ["git", ...who, "commit", "-q", "-m", title, ...(body ? ["-m", body] : [])],
    cwd: env.root,
    env: { GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at },
  });
  if (r.exitCode !== 0) throw new Error(r.stderr);
  return gitIn(runner, env.root, "rev-parse", "HEAD");
}

const merged = (pr: number, sha: string, on: number, labels: string[] = []): Merged => ({
  ...{ pr, sha, labels, mergedAt: day(on), alone: true },
});
const of = (pr: number) => history.merges.find((m) => m.pr === pr) as FollowedMerge;

beforeAll(async () => {
  env = createTestEnv();
  await gitIn(runner, env.root, "init", "-q", "-b", "main");
  const models = (opus: string) => ({ "config/models.json": `{ "opus": "${opus}" }` });
  await change("start", 0, { ...models("old"), "src/a.ts": lines("old", 3) });
  const one = await change("one (#1)", 1, { "src/one.ts": lines("one", 6) });
  await change("other", 1.2, models("new"));
  const two = await change("two (#2)", 2, { "src/two.ts": lines("two", 60) });
  const three = await change("three (#3)", 3, { "src/three.ts": lines("three", 6) });
  const docs = await change("docs (#4)", 3, { "README.md": "a\nb\nc\n" });
  // A repair of one, and a big change that also touches three.
  await change("fix one (#5)", 4, { "src/one.ts": lines("one", 6).replace(/= [0-3]/g, "= 9") });
  await change("big (#6)", 5, {
    "src/three.ts": lines("three", 6).replace(/= [0-2]/g, "= 9"),
    "src/big.ts": lines("big", 40),
  });
  await change('Revert "two (#2)" (#7)', 6, { "src/two.ts": "\n" }, `This reverts commit ${two}.`);
  await change("new docs (#8)", 7, { "README.md": "x\ny\nz\n" });
  const late = await change("late (#9)", 8, { "src/late.ts": lines("late", 3) });
  const gone = merged(10, "0".repeat(40), 8);
  const all = [merged(1, one, 1), merged(2, two, 2), merged(3, three, 3), merged(4, docs, 3)];
  history = await followMerges(git, [...all, merged(9, late, 8), gone], START + 9 * 86_400_000);
});
afterAll(() => env.cleanup());

describe("what became of a merge", () => {
  test("a later change that is mostly a rewrite of its lines makes it bad", () => {
    expect(of(1)).toMatchObject({ verdict: "bad", kind: "small", touchedBy: [5], model: "old" });
    expect(of(1).why).toBe("#5 was mostly a rewrite of its lines");
  });

  test("so does a revert", () => {
    expect(of(2)).toMatchObject({ verdict: "bad", why: "reverted by #7", kind: "large" });
  });

  test("a rewrite inside a big change is listed for a person, and the merge counts as clean", () => {
    expect(of(3)).toMatchObject({ verdict: "clean", why: "", touchedBy: [6], model: "new" });
  });

  test("new text is no repair, and a fresh merge is still open", () => {
    expect(of(4)).toMatchObject({ verdict: "clean", kind: "docs", touchedBy: [] });
    expect(of(9)).toMatchObject({ verdict: "open" });
  });

  test("a merge that is not on the main line can't be followed", () => {
    expect(history.merges.map((m) => m.pr)).toEqual([1, 2, 3, 4, 9]);
    expect(history.model).toBe("new");
  });

  test("git that fails stops the count", async () => {
    const broken: Git = async () => ({ exitCode: 1, stdout: "", stderr: "no", timedOut: false });
    await expect(followMerges(broken, [], START)).rejects.toThrow("git log failed: no");
  });
});

describe("a person's label", () => {
  const revert = { sha: "b", atMs: START, title: "Revert it (#8)", body: "Reverts o/r#1" };
  test("weighs more than what git shows", () => {
    expect(badSign(merged(1, "a", 0), [revert], [])).toBe("reverted by #8");
    expect(badSign(merged(1, "a", 0, ["merge:fine"]), [revert], [])).toBe("");
    expect(badSign(merged(1, "a", 0, ["merge:bad"]), [], [])).toContain("a person");
  });

  test("a fix after 14 days is no sign, and neither is the revert of another one", () => {
    const by = { ...revert, title: "fix (#9)", body: "", atMs: START + 15 * 86_400_000 };
    expect(badSign(merged(1, "a", 0), [], [{ by, lines: 5, of: 5 }])).toBe("");
    expect(badSign(merged(12, "a", 0), [revert], [])).toBe("");
  });
});

test("a diff gives the lines that it takes away, and the size of the change", () => {
  const diff =
    "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -2 +2,3 @@\n-x\n+y\n@@ -9,0 +12 @@\n+z\n";
  expect(lossesOf(diff)).toEqual({ losses: [{ file: "a.ts", ranges: ["2,+1"] }], of: 5 });
  expect(pullOf({ title: "Merge pull request #12 from o/b" })).toBe(12);
  expect(pullOf({ title: "no pull request" })).toBeNull();
});

test("a pull request for two issues is one merge", () => {
  const m = merged(1, "a", 0);
  expect(uniqueMerges([{ ...m, alone: false }, m, merged(2, "b", 0)])).toHaveLength(2);
});

test("the record says what became of the merges, and a record from before says nothing", () => {
  const before = buildRecord("o/r", "2026-11-26", START, []);
  expect(renderMarkdown(before)).not.toContain("After the merge");
  const page = renderMarkdown(withAfter(before, history));
  expect(page).toContain("5 changes merged without a person. 4 are old enough to judge, and 2");
  expect(page).toContain("| changes of only docs | have 2 of the 5");
  expect(page).toContain("| [#1](https://github.com/o/r/pull/1) | bad: #5 was mostly");
  expect(tallyAfter([], START).atMostPercent).toBeNull();
  expect(afterWords(tallyAfter([], START))).toContain("None is old enough");
});
