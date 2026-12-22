import { describe, expect, test } from "bun:test";
import { scanDiffForDestructiveCommands } from "./destructive-diff";

describe("scanDiffForDestructiveCommands", () => {
  const diffFor = (path: string, line: string) =>
    `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n context\n+${line}\n`;

  test("finds an added command with its file, and ignores prose, comments and removed lines", () => {
    expect(scanDiffForDestructiveCommands(diffFor("scripts/clean.sh", "rm -rf /"))).toEqual([
      { path: "scripts/clean.sh", command: "rm -rf /", reason: "recursively changes /" },
    ]);
    expect(scanDiffForDestructiveCommands(diffFor("docs/safety.md", "rm -rf /"))).toEqual([]);
    expect(scanDiffForDestructiveCommands(diffFor("scripts/clean.sh", "# rm -rf /"))).toEqual([]);
    const removed = diffFor("scripts/clean.sh", "echo ok").replace(" context", "-rm -rf /");
    expect(scanDiffForDestructiveCommands(removed)).toEqual([]);
  });
});
