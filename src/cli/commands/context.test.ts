import { describe, expect, test } from "bun:test";
import { ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { contextCommand } from "./context";

describe("context CLI command", () => {
  test("prints help on --help", async () => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, {
      context: {
        repoDir: "/repo",
        intelligenceCachePath: "/repo/.claude/intelligence-cache.json",
        memoryRoot: "/home/.shipwright/memory",
        version: "4.1.0",
        noGithub: true,
        now: () => 0,
        randomHex: () => "abc",
        sha256Prefix12: () => "123",
        readText: () => null,
        writeText: () => ok(undefined),
        removeFile: () => false,
        exists: () => false,
        isDir: () => false,
        join: (...p) => p.join("/"),
        findMatchingFiles: () => [],
        gitRemoteOrigin: async () => "local",
        gitRecentCommits: async () => "",
        fetchIssueSummary: async () => null,
        listMergedPrs: async () => null,
      },
    });
    expect(await contextCommand.run(["--help"], ctx)).toBe(0);
    expect(io.outLines.join("\n")).toContain("COMMANDS");
  });
});
