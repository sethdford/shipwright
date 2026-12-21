import { describe, expect, test } from "bun:test";
import {
  GIT_LOG_FIELD_SEP,
  GIT_LOG_RECORD_SEP,
  inferRepoSlug,
  isEligibleEvalCommit,
  mineHoldoutManifest,
  parseGitNumstatLog,
} from "./eval-miner";
import { parseHoldoutManifest } from "./holdout-corpus";

const SHA1 = "a".repeat(40);
const SHA2 = "b".repeat(40);
const SHA3 = "c".repeat(40);
const PARENT = "0".repeat(40);

function makeLogRecord(sha: string, subject: string, numstat: string): string {
  return [
    GIT_LOG_RECORD_SEP,
    sha,
    GIT_LOG_FIELD_SEP,
    PARENT,
    GIT_LOG_FIELD_SEP,
    "2026-12-20T12:00:00Z",
    GIT_LOG_FIELD_SEP,
    subject,
    GIT_LOG_FIELD_SEP,
    "Fixes edge case cleanly.",
    GIT_LOG_FIELD_SEP,
    numstat,
  ].join("");
}

describe("W2-23 git-history holdout eval miner (#8639)", () => {
  test("inferRepoSlug handles HTTPS and SSH remotes", () => {
    expect(inferRepoSlug("https://github.com/sethdford/shipwright.git")).toBe(
      "sethdford/shipwright",
    );
    expect(inferRepoSlug("git@github.com:sethdford/shipwright.git")).toBe("sethdford/shipwright");
    expect(inferRepoSlug("")).toBe("local/repo");
  });

  test("parses numstat log, rejects protected-path and test-less commits, and emits schema-valid HoldoutManifest", () => {
    const raw = [
      makeLogRecord(
        SHA1,
        "fix(delivery): guard empty diff (#9060)",
        "12\t3\tsrc/contexts/delivery/domain/foo.ts\n18\t0\tsrc/contexts/delivery/domain/foo.test.ts\n",
      ),
      makeLogRecord(
        SHA2,
        "ci: touch workflow",
        "4\t1\t.github/workflows/test.yml\n4\t1\tsrc/foo.test.ts\n",
      ),
      makeLogRecord(SHA3, "docs: update readme only", "10\t2\tREADME.md\n"),
    ].join("\n");

    const commits = parseGitNumstatLog(raw);
    expect(commits.length).toBe(3);
    const [c0, c1, c2] = commits;
    if (!c0 || !c1 || !c2) throw new Error("expected 3 parsed commits");
    expect(isEligibleEvalCommit(c0)).toBe(true);
    expect(isEligibleEvalCommit(c1)).toBe(false);
    expect(isEligibleEvalCommit(c2)).toBe(false);

    const report = mineHoldoutManifest(
      { repo: "sethdford/shipwright", headSha: SHA1, maxCases: 10, split: "auto" },
      commits,
    );
    expect(report.manifest.cases.length).toBe(1);
    expect(report.skippedCommits).toBe(2);
    expect(report.manifest.cases[0]?.issue).toBe(9060);
    expect(report.manifest.cases[0]?.tier).toBe("small");
    expect(report.manifest.cases[0]?.oracleCommands).toEqual([
      ["bun", "test", "src/contexts/delivery/domain/foo.test.ts"],
    ]);
    expect(parseHoldoutManifest(report.manifest).ok).toBe(true);
  });
});
