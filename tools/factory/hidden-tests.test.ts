import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { FEATURES, issueFor } from "./engineer";
import { brokenOnMain, hiddenFailures, tooManyMissed } from "./hidden-tests";
import { createWorld, type World } from "./world";

const features = FEATURES.filter((f) => f.name === "reaches");
let world: World;

/** Puts `code` on a branch, with an open pull request for the issue. */
function deliver(code: string): void {
  const [issue] = features.map((f) =>
    world.github.store.createIssue({ ...issueFor(f), labels: [] }),
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: world.work, stdio: "pipe" }).toString().trim();
  git("checkout", "-q", "-b", "feat");
  writeFileSync(join(world.work, "calc.ts"), code);
  git("commit", "-qam", "feat");
  git("push", "-q", "origin", "feat");
  world.github.store.createPull({
    title: "feat",
    body: `Closes #${issue?.number}`,
    labels: [],
    headRef: "feat",
    headSha: git("rev-parse", "HEAD"),
    baseSha: git("rev-parse", "main"),
    files: [],
  });
}

beforeEach(() => {
  world = createWorld({ respond: () => ({ text: "done" }) });
});
afterEach(() => world.close());

test("code that works passes", () => {
  deliver("export const reaches = (a: number, b: number): number => (a >= b ? 1 : 0);\n");
  expect(hiddenFailures(world, features)).toEqual([]);
});

test("code that is wrong at the edge fails", () => {
  deliver("export const reaches = (a: number, b: number): number => (a > b ? 1 : 0);\n");
  expect(hiddenFailures(world, features).join()).toContain("fails the hidden tests");
});

test("an issue nobody worked on fails", () => {
  expect(hiddenFailures(world, features).join()).toContain("no pull request");
});

test("main is judged as a whole, and the broken feature is named", () => {
  expect(brokenOnMain(world, features).join()).toContain("hidden tests of reaches");
});

test("main passes with every merged feature in it", () => {
  deliver("export const reaches = (a: number, b: number): number => (a >= b ? 1 : 0);\n");
  execFileSync("git", ["push", "-q", "origin", "feat:main"], { cwd: world.work, stdio: "pipe" });
  expect(brokenOnMain(world, features)).toEqual([]);
});

test("one miss more than allowed reports them all", () => {
  expect(tooManyMissed(["a"], 1)).toEqual([]);
  expect(tooManyMissed(["a", "b"], 1)).toEqual(["a", "b"]);
  expect(tooManyMissed(["a"])).toEqual(["a"]);
});
