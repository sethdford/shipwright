import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Feature, issueFor, testFile } from "./engineer";
import type { World } from "./world";

/** Runs the tests in `dir` in a folder of their own; null when they pass. */
export function failuresIn(world: World, dir: string, tests: readonly Feature[]): string | null {
  mkdirSync(join(dir, "hidden"));
  for (const feature of tests) {
    writeFileSync(join(dir, "hidden", `${feature.name}.test.ts`), testFile(feature, "../"));
  }
  const run = Bun.spawnSync([process.execPath, "test", "./hidden/"], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: world.home },
  });
  return run.exitCode === 0 ? null : run.stderr.toString();
}

/** Puts the code that an issue ended with into `dir`; returns why it can't, if it can't. */
export function checkoutResult(world: World, title: string, dir: string): string | null {
  const { store } = world.github;
  const issue = store.listIssues({ state: "all" }).find((i) => i.title === title);
  const mentions = new RegExp(`#${issue?.number}\\b`);
  const pull = store.listPulls("all").findLast((p) => mentions.test(p.body));
  if (!pull) return `"${title}" has no pull request to test`;
  const ref = pull.state === "merged" ? "main" : pull.headRef;
  return world.git.checkout(ref, dir) ? null : `"${title}": cannot check out ${ref}`;
}

/**
 * Runs, against the code each issue ended with, tests that no agent has seen: on main once it is
 * merged, on the pull request's branch while it is open. Returns what they found.
 */
export function hiddenFailures(world: World, features: readonly Feature[]): readonly string[] {
  return features.flatMap((feature) => {
    const { title } = issueFor(feature);
    const dir = join(world.root, "hidden", feature.name);
    const missing = checkoutResult(world, title, dir);
    if (missing) return [missing];
    const failed = failuresIn(world, dir, [feature]);
    return failed ? [`"${title}" fails the hidden tests:\n${failed.slice(-800)}`] : [];
  });
}

/** A real model may miss as many issues as the scenario says; one more, and each miss is a problem. */
export const tooManyMissed = (failures: readonly string[], mayMiss = 0): readonly string[] =>
  failures.length > mayMiss ? failures : [];

/** Everything that was merged must still work together on main when the bake is over. */
export function brokenOnMain(world: World, merged: readonly Feature[]): readonly string[] {
  if (merged.length === 0) return [];
  const dir = join(world.root, "hidden", "main");
  if (!world.git.checkout("main", dir)) return ["main cannot be checked out"];
  const failed = failuresIn(world, dir, merged);
  if (!failed) return [];
  const names = [...failed.matchAll(/^\(fail\) (\S+)/gm)].map((m) => m[1]);
  return [`main fails the hidden tests of ${names.join(", ") || `${failed.slice(-800)}`}`];
}
