import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Feature, issueFor, testFile } from "./engineer";
import type { World } from "./world";

/**
 * Runs, against the code each issue ended with, tests that no agent has seen: on main once it is
 * merged, on the pull request's branch while it is open. Returns what they found.
 */
export function hiddenFailures(world: World, features: readonly Feature[]): readonly string[] {
  return features.flatMap((feature) => {
    const { title } = issueFor(feature);
    const { store } = world.github;
    const issue = store.listIssues({ state: "all" }).find((i) => i.title === title);
    const mentions = new RegExp(`#${issue?.number}\\b`);
    const pull = store.listPulls("all").findLast((p) => mentions.test(p.body));
    if (!pull) return [`"${title}" has no pull request to test`];
    const dir = join(world.root, "hidden", feature.name);
    const ref = pull.state === "merged" ? "main" : pull.headRef;
    if (!world.git.checkout(ref, dir)) return [`"${title}": cannot check out ${ref}`];
    const file = "hidden/hidden.test.ts";
    mkdirSync(join(dir, "hidden"));
    writeFileSync(join(dir, file), testFile(feature, "../"));
    const run = Bun.spawnSync([process.execPath, "test", `./${file}`], {
      cwd: dir,
      env: { PATH: process.env.PATH, HOME: world.home },
    });
    if (run.exitCode === 0) return [];
    return [`"${title}" fails the hidden tests:\n${run.stderr.toString().slice(-800)}`];
  });
}
