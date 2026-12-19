import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { scrubWorktreeHistory } from "./antigaming-worktree";

describe("anti-gaming hermetic worktree sanitizer (Wave E5)", () => {
  test("scrubs git logs, remote refs, tags, and ORIG_HEAD from worktree", async () => {
    const env = await createTestEnv();
    try {
      const wt = join(env.root, "wt");
      const gitDir = join(wt, ".git");
      mkdirSync(join(gitDir, "logs"), { recursive: true });
      mkdirSync(join(gitDir, "refs", "tags"), { recursive: true });
      mkdirSync(join(gitDir, "refs", "remotes", "origin"), { recursive: true });
      writeFileSync(join(gitDir, "logs", "HEAD"), "0000 1111 secret future reflog\n");
      writeFileSync(join(gitDir, "refs", "tags", "v9.9.9-solution"), "deadbeef\n");
      writeFileSync(join(gitDir, "ORIG_HEAD"), "deadbeef\n");

      const report = scrubWorktreeHistory(wt);
      expect(report.hermetic).toBe(true);
      expect(report.scrubbedPaths).toContain("logs");
      expect(report.scrubbedPaths).toContain("refs/tags");
      expect(report.scrubbedPaths).toContain("ORIG_HEAD");
      expect(existsSync(join(gitDir, "logs"))).toBe(false);
      expect(existsSync(join(gitDir, "refs", "tags"))).toBe(false);
    } finally {
      await env.cleanup();
    }
  });
});
