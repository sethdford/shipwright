/**
 * Issues of Shipwright itself that did not merge without help. Today's Shipwright gets each of them
 * again, on the code from before its fix, with the text that it had. A replay shows whether what
 * stopped the issue then is gone. It says nothing about a merge rate: they were picked because they
 * failed, and Shipwright has been repaired with some of them in mind.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ForeignCase } from "./cases";

interface OldIssue {
  readonly number: number;
  /** The merge commit of its fix; the replay starts at the first parent. */
  readonly fix: string;
  /** Only tests that a correct change passes: none for names that the issue does not give. */
  readonly tests: readonly string[];
  /** Runs only the tests with this in their name. */
  readonly only?: string;
}

const OLD: readonly OldIssue[] = [
  {
    number: 9236,
    fix: "ec7c891add53df4fd84ceb11b9fb3be61b436779",
    tests: ["src/adapters/delivery/git-pipeline-ops-format-python.test.ts"],
  },
  {
    number: 9230,
    fix: "f5a8ea421b5bd6945785b687eaa82be0a161cf09",
    tests: [
      "src/adapters/delivery/git-pipeline-ops-format-rust-go.test.ts",
      "src/adapters/delivery/git-pipeline-ops-format.test.ts",
    ],
  },
  {
    number: 9225,
    fix: "731fab46941b1640c788a6df9236e7feca9a9fd3",
    tests: ["src/shutdown-last-output.test.ts"],
  },
  {
    number: 9222,
    fix: "a54464c0e38427a21980c0fbad81ff395a35bfd2",
    tests: ["src/contexts/delivery/application/pipeline-stages-planning.test.ts"],
    only: "AC-1",
  },
  {
    number: 9205,
    fix: "0676dd4d811a3d106e0fa08f2c7a65c103371b86",
    tests: ["src/adapters/observability/fs-vitals-errors.test.ts"],
  },
];

function toCase({ number, fix, tests, only }: OldIssue): ForeignCase {
  const text = readFileSync(join(import.meta.dir, "old-issues", `${number}.md`), "utf8");
  const [heading = "", ...body] = text.split("\n");
  return {
    name: `issue-${number}`,
    repo: "sethdford/shipwright",
    fix,
    url: `https://github.com/sethdford/shipwright/issues/${number}`,
    title: heading.replace(/^# /, ""),
    body: body.join("\n").trim(),
    tests,
    setup: [["bun", "install", "--frozen-lockfile", "--ignore-scripts"]],
    judge: ["bun", "test", ...tests, ...(only ? ["-t", only] : [])],
  };
}

export const OLD_ISSUES: readonly ForeignCase[] = OLD.map(toCase);
