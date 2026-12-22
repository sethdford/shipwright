import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { commitAll, gitIn, isolatedRunner } from "../../testing/git-fixture";
import { GitBaseMerge } from "./git-base-merge";

let world: AdapterWorld;
const repo = () => world.path("repo");
const runner = isolatedRunner(() => world.env);
const git = (...args: string[]) => gitIn(runner, repo(), ...args);
const port = () => new GitBaseMerge(runner, { HOME: world.env.home, PATH: "/usr/bin:/bin" });

/** Writes `text` to a file on a branch and commits it. */
async function commitOn(branch: string, file: string, text: string): Promise<string> {
  await git("checkout", "-q", branch);
  world.file(`repo/${file}`, text);
  await commitAll(runner, repo(), `${branch}: ${file}`);
  return git("rev-parse", "HEAD");
}

beforeEach(async () => {
  world = adapterWorld();
  world.file("repo/a.txt", "one\ntwo\nthree\n");
  await git("init", "-q", "-b", "main");
  await commitAll(runner, repo(), "start");
  await git("remote", "add", "origin", repo());
  await git("branch", "work");
});
afterEach(() => world.env.cleanup());

test("a branch that holds the base needs nothing, one behind it only moves forward", async () => {
  await git("checkout", "-q", "work");
  expect(await port().merge(repo(), "main")).toEqual({ ok: true, value: { kind: "current" } });
  const base = await commitOn("main", "b.txt", "b");
  await git("checkout", "-q", "work");
  const merged = await port().merge(repo(), "main");
  expect(merged).toEqual({ ok: true, value: { kind: "clean", commit: base } });
  expect((await port().advance(repo(), base)).ok).toBe(true);
  expect(await git("rev-parse", "HEAD")).toBe(base);
});

test("changes to different files merge, and the checkout stays as it is until then", async () => {
  await commitOn("main", "b.txt", "b");
  const head = await commitOn("work", "c.txt", "c");
  const merged = await port().merge(repo(), "main");
  if (!merged.ok || merged.value.kind !== "clean") throw new Error("not clean");
  expect(await git("rev-parse", "HEAD")).toBe(head);
  await port().advance(repo(), merged.value.commit);
  expect(existsSync(world.path("repo/b.txt"))).toBe(true);
  expect(await port().holdsResolvedConflict(repo(), "main")).toBe(false);
  expect((await port().advance(repo(), "none")).ok).toBe(false);
});

test("a conflict is sealed only when no marker is left, and the merge says so", async () => {
  await commitOn("main", "a.txt", "one\nbase\nthree\n");
  await commitOn("work", "a.txt", "one\nwork\nthree\n");
  const merged = await port().merge(repo(), "main");
  if (!merged.ok || merged.value.kind !== "conflict") throw new Error("no conflict");
  const conflict = merged.value;
  expect(conflict).toMatchObject({ files: ["a.txt"], unmarked: [] });
  const draft = await port().openDraft(repo(), conflict.commit);
  if (!draft.ok) throw new Error(draft.error.message);
  const file = `${draft.value}/a.txt`;
  expect(readFileSync(file, "utf8")).toContain("<<<<<<<");
  expect(await port().seal(draft.value, conflict, "Merge main")).toMatchObject({
    ok: false,
    error: { message: "conflict markers are left in a.txt" },
  });
  writeFileSync(file, "one\nboth\nthree\n");
  await commitAll(runner, draft.value, "resolved");
  const sealed = await port().seal(draft.value, conflict, "Merge main");
  await port().closeDraft(repo(), draft.value);
  expect(existsSync(draft.value)).toBe(false);
  if (!sealed.ok) throw new Error(sealed.error.message);
  expect((await port().advance(repo(), sealed.value)).ok).toBe(true);
  expect(readFileSync(world.path("repo/a.txt"), "utf8")).toBe("one\nboth\nthree\n");
  expect(await git("rev-parse", "HEAD^1", "HEAD^2")).toBe(`${conflict.head}\n${conflict.base}`);
  // A person has to look at a merge like this one.
  expect(await port().holdsResolvedConflict(repo(), "main")).toBe(true);
});

test("a base that does not exist and a checkout that cannot be opened are errors", async () => {
  await git("checkout", "-q", "work");
  expect((await port().merge(repo(), "none")).ok).toBe(false);
  expect((await port().openDraft(repo(), "none")).ok).toBe(false);
});
