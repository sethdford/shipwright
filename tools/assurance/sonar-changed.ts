/**
 * Sonar's rules over the source files that this branch changed, as part of `bun run lint`: seconds
 * instead of the minute and a half of the whole scorecard. A builder then sees a finding before its pull
 * request does; one nested ternary cost the run of issue 9415 a repair round and its merge (ADR-0092).
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const git = (root: string, ...args: readonly string[]): readonly string[] | null => {
  const r = Bun.spawnSync(["git", "-C", root, ...args], { stdout: "pipe", stderr: "ignore" });
  return r.exitCode === 0 ? r.stdout.toString().split("\0").filter(Boolean) : null;
};

/** An agent's clone has no `origin`, so there the last commits stand for the branch. */
const BASES = ["origin/main...", "HEAD~10", "HEAD"] as const;

/** Changed and new files under `src/` that Sonar's rules read, or null when git cannot say. */
export function changedSources(root: string): readonly string[] | null {
  const names = ["--name-only", "-z", "--no-renames", "--diff-filter=d"];
  let since: readonly string[] | null = null;
  for (const base of BASES) since ??= git(root, "diff", ...names, base, "--", "src");
  const now = git(root, "diff", ...names, "HEAD", "--", "src");
  const fresh = git(root, "ls-files", "-z", "--others", "--exclude-standard", "--", "src");
  if (!since || !now || !fresh) return null;
  return [...new Set([...since, ...now, ...fresh])].filter(
    (f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && existsSync(join(root, f)),
  );
}

export function checkChanged(root: string): number {
  const sonar = join(root, "tools/assurance/sonar");
  const eslint = join(sonar, "node_modules/.bin/eslint");
  if (!existsSync(eslint)) {
    console.log(
      "sonar: not run, its packages are missing (`bun install` in tools/assurance/sonar). CI runs it.",
    );
    return 0;
  }
  const files = changedSources(root);
  if (files === null) {
    console.error("sonar: git cannot say which files changed");
    return 1;
  }
  if (files.length > 0) {
    const argv = [eslint, "-c", join(sonar, "eslint.config.mjs"), ...files];
    const r = Bun.spawnSync(argv, { cwd: root, stdout: "inherit", stderr: "inherit" });
    if (r.exitCode !== 0) return 1;
  }
  console.log(`sonar: no finding in ${files.length} changed file(s)`);
  return 0;
}

if (import.meta.main) process.exit(checkChanged(resolve(import.meta.dir, "../..")));
