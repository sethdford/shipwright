import { describe, expect, test } from "bun:test";
import {
  bumpVersion,
  compareVersions,
  getCommitType,
  parseGitLog,
  parseVersion,
  recommendBump,
  renderChangelogMarkdown,
} from "./release-semver";

describe("release-semver domain", () => {
  test("parses, bumps, and compares semver strings", () => {
    expect(parseVersion("v1.2.3")).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseVersion("invalid")).toBeNull();
    expect(bumpVersion("v1.2.3", "patch")).toBe("v1.2.4");
    expect(bumpVersion("v1.2.3", "minor")).toBe("v1.3.0");
    expect(bumpVersion("v1.2.3", "major")).toBe("v2.0.0");
    expect(compareVersions("v1.2.3", "v1.2.3")).toBe(0);
    expect(compareVersions("v1.2.3", "v1.3.0")).toBe(-1);
    expect(compareVersions("v2.0.0", "v1.9.9")).toBe(1);
  });

  test("classifies conventional commits, recommends bumps, and renders markdown", () => {
    expect(getCommitType("feat(auth): add login")).toBe("feat");
    expect(getCommitType("fix: handle null")).toBe("fix");
    const row = (...fields: string[]) => `${fields.join("\u001f")}\u001e`;
    const commits = parseGitLog(
      [
        row("abc1234", "Ann", "2026-01-15", "feat: add auth", "A | table\nin the | body"),
        row("def5678", "Bob", "2026-01-14", "fix: a|b", ""),
      ].join("\n"),
    );
    expect(commits.map((c) => c.subject)).toEqual(["feat: add auth", "fix: a|b"]);
    expect(recommendBump(commits)).toBe("minor");
    const md = renderChangelogMarkdown("v1.0.0", "v1.1.0", commits);
    expect(md).toContain("### Features");
    expect(md).toContain("### Bug Fixes");
    const breaking = [
      row("a", "", "", "feat(api)!: drop v1", ""),
      row("b", "", "", "fix: x", "BREAKING CHANGE: y"),
    ];
    for (const commit of breaking) expect(recommendBump(parseGitLog(commit))).toBe("major");
    expect(parseGitLog("")).toEqual([]);
  });
});
