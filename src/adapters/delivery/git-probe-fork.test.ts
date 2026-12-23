import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GitProbeForkAdapter } from "./git-probe-fork";

describe("GitProbeForkAdapter (Probe-and-Resume disposable fork)", () => {
  test("mirrors uncommitted edits, exposes S0 via baseRef, isolates destructive probes, and cleans up", async () => {
    const env = createTestEnv();
    const runner = new BunProcessRunner();
    const repo = join(env.root, "repo");
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => runner.run({ argv: ["git", "-C", repo, ...args] });
    try {
      await git("init", "-q");
      await git("config", "user.name", "Test");
      await git("config", "user.email", "test@example.com");
      writeFileSync(join(repo, "app.ts"), "export const v = 1;\n");
      await git("add", "app.ts");
      await git("commit", "-q", "-m", "initial");
      const baseSha = (await git("rev-parse", "HEAD")).stdout.trim();

      // Candidate leaves an uncommitted edit + a new untracked file
      writeFileSync(join(repo, "app.ts"), "export const v = 2;\n");
      writeFileSync(join(repo, "new.ts"), "export const extra = true;\n");
      // Installed packages, which git ignores
      writeFileSync(join(repo, ".gitignore"), "node_modules\n");
      mkdirSync(join(repo, "node_modules/dep"), { recursive: true });
      writeFileSync(join(repo, "node_modules/dep/index.js"), "module.exports = 1;\n");

      const adapter = new GitProbeForkAdapter(runner, {
        HOME: env.home,
        PATH: "/usr/local/bin:/usr/bin:/bin",
      });
      let seenForkDir = "";
      const res = await adapter.withCandidateFork(repo, baseSha, async (forkDir) => {
        seenForkDir = forkDir;
        expect(readFileSync(join(forkDir, "app.ts"), "utf8")).toContain("v = 2");
        expect(readFileSync(join(forkDir, "new.ts"), "utf8")).toContain("extra = true");
        // S0 is directly queryable via baseSha
        const s0 = await runner.run({ argv: ["git", "-C", forkDir, "show", `${baseSha}:app.ts`] });
        expect(s0.stdout).toContain("v = 1");
        // Destructive probe inside the fork must NOT affect candidate checkout
        writeFileSync(join(forkDir, "app.ts"), "CORRUPTED_BY_PROBE\n");
        const dep = join(forkDir, "node_modules/dep/index.js");
        expect(readFileSync(dep, "utf8")).toContain("module.exports = 1");
        writeFileSync(dep, "CORRUPTED_BY_PROBE\n");
        return "probed";
      });

      expect(res).toEqual({ ok: true, value: "probed" });
      expect(existsSync(seenForkDir)).toBe(false);
      expect(readFileSync(join(repo, "app.ts"), "utf8")).toContain("v = 2");
      const dep = join(repo, "node_modules/dep/index.js");
      expect(readFileSync(dep, "utf8")).toContain("module.exports = 1");
    } finally {
      env.cleanup();
    }
  });
});
