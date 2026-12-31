import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createTestEnv } from "../../src/testing/test-env";
import { changedSources, checkChanged } from "./sonar-changed";

function repo(work: (root: string, git: (...args: string[]) => void) => void) {
  const env = createTestEnv();
  try {
    const root = join(env.root, "repo");
    mkdirSync(root);
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    const git = (...args: string[]) => {
      const r = Bun.spawnSync(["git", "-C", root, ...who, ...args]);
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    };
    git("init", "-q");
    work(root, git);
  } finally {
    env.cleanup();
  }
}

function put(root: string, file: string, text = "export {};\n") {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

test("committed, edited and new sources count; tests, other files and removed ones don't", () => {
  repo((root, git) => {
    for (const f of ["src/old.ts", "src/gone.ts", "src/edited.ts"]) put(root, f);
    git("add", ".");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    for (const f of ["src/done.ts", "src/done.test.ts", "tools/x.ts", "src/a.md"]) put(root, f);
    git("rm", "-q", "src/gone.ts");
    git("add", ".");
    git("commit", "-qm", "work");
    put(root, "src/edited.ts", "export const a = 1;\n");
    put(root, "src/new file.ts");
    expect([...(changedSources(root) ?? [])].sort()).toEqual([
      "src/done.ts",
      "src/edited.ts",
      "src/new file.ts",
    ]);
  });
});

test("a clone without origin, and with a short history, still checks what is not committed", () => {
  repo((root, git) => {
    put(root, "src/old.ts");
    git("add", ".");
    git("commit", "-qm", "base");
    put(root, "src/new.ts");
    expect(changedSources(root)).toEqual(["src/new.ts"]);
  });
});

test("a clone without origin takes the last commits for the branch", () => {
  repo((root, git) => {
    for (let i = 0; i < 12; i++) {
      put(root, `src/f${i}.ts`);
      git("add", ".");
      git("commit", "-qm", `c${i}`);
    }
    expect(changedSources(root)).toContain("src/f11.ts");
    expect(changedSources(root)).not.toContain("src/f0.ts");
  });
});

test("without Sonar's packages it says so and passes, because CI runs them", () => {
  repo((root) => {
    expect(checkChanged(root)).toBe(0);
  });
});

test("a finding fails, and so does a folder that git does not know", () => {
  repo((root, git) => {
    const eslint = "tools/assurance/sonar/node_modules/.bin/eslint";
    // Stands in for Sonar's rules: it refuses a file that holds a nested ternary.
    put(root, eslint, "#!/usr/bin/env bash\nshift 2\n! grep -l '? .* ? ' \"$@\"\n");
    Bun.spawnSync(["chmod", "+x", join(root, eslint)]);
    put(root, "src/ok.ts");
    git("add", "src");
    git("commit", "-qm", "base");
    expect(checkChanged(root)).toBe(0);
    put(root, "src/bad.ts", "export const a = b ? 1 : c ? 2 : 3;\n");
    expect(checkChanged(root)).toBe(1);
    Bun.spawnSync(["rm", "-rf", join(root, ".git")]);
    expect(checkChanged(root)).toBe(1);
  });
});
