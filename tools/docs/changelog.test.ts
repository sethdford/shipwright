import { describe, expect, test } from "bun:test";
import { POINTER, pieceProblems, release, strayEntries } from "./changelog";

const LOG = `# Changelog\n\n## [Unreleased]\n\n${POINTER}\n\n---\n\n## [1.0.0] — 2026-01-01\n\n### Added\n- One\n`;

describe("changelog pieces", () => {
  test.each([
    ["fixed-a-name.md", "- It works.\n", 0],
    ["fixed-a-name.md", "- It works,\n  on two lines.\n- And this.\n", 0],
    ["fixed-a-name.md", "It works.\n", 1],
    ["fixed-a-name.md", "", 1],
    ["fixed-a-name.md", "- It works.\n\n### Added\n", 1],
    ["bugfix-a-name.md", "- It works.\n", 1],
    ["fixed.md", "- It works.\n", 1],
  ])("%s with %j has %d problem(s)", (name, text, n) => {
    expect(pieceProblems({ name, text })).toHaveLength(n);
  });

  test("an entry in the changelog itself is sent to a file", () => {
    expect(strayEntries(LOG)).toEqual([]);
    expect(strayEntries(LOG.replace(POINTER, `${POINTER}\n\n### Fixed\n- Mine`))).toHaveLength(1);
    expect(() => strayEntries("# Changelog\n")).toThrow("no ## [Unreleased]");
  });

  test("a release gets every piece, group by group, above the release before it", () => {
    const pieces = [
      { name: "added-b.md", text: "- B\n" },
      { name: "fixed-c.md", text: "- C\n" },
      { name: "added-d.md", text: "- D\n" },
    ];
    const log = release(LOG, pieces, "1.1.0", "2026-02-01");
    expect(strayEntries(log)).toEqual([]);
    expect(log.slice(log.indexOf("---"))).toBe(
      "---\n\n## [1.1.0] — 2026-02-01\n\n### Added\n- B\n- D\n\n### Fixed\n- C\n\n---\n\n## [1.0.0] — 2026-01-01\n\n### Added\n- One\n",
    );
  });
});
