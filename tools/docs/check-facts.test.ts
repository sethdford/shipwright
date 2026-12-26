import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  applyFacts,
  checkFacts,
  coverageProblems,
  namesMajor,
  releasedMajors,
  unlistedCommands,
} from "./check-facts";
import type { DocFacts } from "./facts";

const FACTS: DocFacts = {
  version: "20.0.1",
  commands: "143",
  demoChecks: "43",
  mcpTools: "36",
  rustPrograms: "6",
  theorems: "73",
  coreTheorems: "48",
  stages: "16",
  teamTemplates: "25",
  pipelineTemplates: "9",
  capabilities: "81",
  lastAdr: "0085",
};

describe("numbers on a page", () => {
  test("corrects an old version in the install commands, and names the page", () => {
    const old = "bun add -g github:sethdford/shipwright#v15.0.1\ngit checkout v15.0.1";
    const { text, problems } = applyFacts("README.md", old, FACTS);
    expect(text).toBe("bun add -g github:sethdford/shipwright#v20.0.1\ngit checkout v20.0.1");
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("README.md");
  });

  test("corrects counts, also in bold and in a badge", () => {
    const old = "**127 CLI commands**, 28 checks, badge/interop-21_MCP_Tools, ADR-0001 to ADR-0040";
    expect(applyFacts("p", old, FACTS).text).toBe(
      "**143 CLI commands**, 43 checks, badge/interop-36_MCP_Tools, ADR-0001 to ADR-0085",
    );
  });

  test("leaves a correct page and older history alone", () => {
    const page =
      "143 CLI commands. Releases v7.0.0 to v15.0.1 skip it. All 100 bash commands left.";
    expect(applyFacts("p", page, FACTS)).toEqual({ text: page, problems: [] });
  });
});

describe("releases", () => {
  const changelog =
    "# Changelog\n\n## [20.0.1] — x\n\n## [20.0.0] — x\n\n## [19.0.0] — x\n\n## [9.0.0]";
  const pages = {
    version: "20.0.1",
    changelog,
    readme: "# S\n\n## What's New\n\n| **v20** |\n| **v19** |\n\n## Next\n",
    sidebar: '{ label: "What v19 to v20 Added", link: "/x/" }',
  };

  test("lists each major once, and not the oldest ones", () => {
    expect(releasedMajors(changelog)).toEqual([20, 19]);
  });

  test("a range covers what lies inside it, and v2 is not v20", () => {
    expect(namesMajor("What v10 to v15 Added", 12)).toBe(true);
    expect(namesMajor("What v10 to v15 Added", 16)).toBe(false);
    expect(namesMajor("New in v20", 2)).toBe(false);
  });

  test("passes when the README and the sidebar cover every major", () => {
    expect(coverageProblems(pages)).toEqual([]);
  });

  test("names a release that the README, the website or the changelog leaves out", () => {
    const problems = coverageProblems({
      ...pages,
      version: "21.0.0",
      readme: "\n## What's New\n\nv20\n\n## Older\n\nv19\n",
      sidebar: '{ label: "v20", link: "/x/" }',
    });
    expect(problems).toHaveLength(3);
    expect(problems[0]).toContain("CHANGELOG.md has no entry for 21.0.0");
    expect(problems[1]).toContain('README.md: "What\'s New" does not mention v19');
    expect(problems[2]).toContain("no guide in the sidebar covers v19");
  });
});

test("names a command that the architecture page leaves out", () => {
  expect(unlistedCommands(["demo", "zk"], "| `demo` |")).toEqual([
    "docs/architecture.md: `zk` is missing from the command table.",
  ]);
});

test("the README, the docs and the website match the code", () => {
  expect(checkFacts(resolve(import.meta.dir, "../.."), false)).toEqual([]);
});
