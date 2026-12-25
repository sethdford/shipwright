import { describe, expect, test } from "bun:test";
import {
  aggregateBlameAuthors,
  parseCodeowners,
  parseCount,
  parseGitRemoteSlug,
  parseSearch,
  summarizeActionRuns,
  summarizeCommitHistory,
  truncateSearchText,
} from "./github-query";

describe("integrations github-query domain", () => {
  test("parses SSH and HTTPS git remote URLs", () => {
    expect(parseGitRemoteSlug("git@github.com:myorg/myrepo.git")).toEqual({
      owner: "myorg",
      repo: "myrepo",
    });
    expect(parseGitRemoteSlug("https://github.com/org/repo")).toEqual({
      owner: "org",
      repo: "repo",
    });
  });

  test("parses CODEOWNERS, commits, blame, and workflow run durations", () => {
    const owners = parseCodeowners("# comment\n*.ts @team/frontend\n/api/ @team/backend @alice\n");
    expect(owners).toHaveLength(2);
    expect(owners[0]?.owners).toEqual(["@team/frontend"]);

    const commits = summarizeCommitHistory(
      '[{"sha":"abc1234567890","commit":{"message":"Fix bug\\n\\nDetails","author":{"name":"alice","date":"2026-02-10T12:00:00Z"}}}]',
    );
    expect(commits[0]?.sha).toBe("abc1234");
    expect(commits[0]?.message).toBe("Fix bug");

    const blame = aggregateBlameAuthors(
      '[{"commit":{"author":{"name":"alice","date":"2026-02-10"}}},{"commit":{"author":{"name":"alice","date":"2026-02-09"}}},{"commit":{"author":{"name":"bob","date":"2026-02-08"}}}]',
    );
    expect(blame[0]).toEqual({ author: "alice", commits: 2, lastDate: "2026-02-10" });

    const runs = summarizeActionRuns(
      '{"workflow_runs":[{"id":123,"conclusion":"success","created_at":"2026-02-10T12:00:00Z","updated_at":"2026-02-10T12:05:00Z"}]}',
    );
    expect(runs[0]?.duration_seconds).toBe(300);
    expect(truncateSearchText("a".repeat(120))).toHaveLength(100);
  });

  test("refuses an answer of another form instead of reading nothing in it", () => {
    const answer = '{"message":"Not Found"}';
    for (const read of [
      summarizeCommitHistory,
      aggregateBlameAuthors,
      summarizeActionRuns,
      parseSearch,
      parseCount,
    ]) {
      expect(() => read(answer)).toThrow();
    }
    expect(parseCount('{"data":{"repository":{"defaultBranchRef":null}}}')).toBe(0);
  });
});
