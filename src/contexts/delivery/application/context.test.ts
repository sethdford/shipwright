import { describe, expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import type { ContextPorts } from "../context-ports";
import { runContextCommand } from "./context";

function makeContextPorts(initial: Record<string, string> = {}): ContextPorts {
  const files = new Map<string, string>(Object.entries(initial));
  return {
    repoDir: "/repo",
    intelligenceCachePath: "/repo/.claude/intelligence-cache.json",
    memoryRoot: "/home/.shipwright/memory",
    version: "4.1.0",
    noGithub: true,
    now: () => 1_700_000_000_000,
    randomHex: () => "deadbeef01234567",
    sha256Prefix12: () => "abcdef012345",
    readText: (p) => files.get(p) ?? null,
    writeText: (p, c) => {
      files.set(p, c);
      return ok(undefined);
    },
    removeFile: (p) => files.delete(p),
    exists: (p) => files.has(p),
    isDir: () => false,
    join: (...parts) => parts.join("/").replace(/\/+/g, "/"),
    findMatchingFiles: () => [],
    gitRemoteOrigin: async () => "local",
    gitRecentCommits: async () => "abc1234 fix: something",
    fetchIssueSummary: async () => null,
    listMergedPrs: async () => null,
  };
}

function makeIo() {
  const out: string[] = [];
  const errLines: string[] = [];
  return {
    out,
    errLines,
    io: { out: (s: string) => out.push(s), err: (s: string) => errLines.push(s) },
  };
}

describe("runContextCommand", () => {
  test("gather, show, and clear lifecycle", async () => {
    const ports = makeContextPorts({
      "/repo/docs/reference/legacy-guide.md":
        "## Shell Standards\n- strict\n### Common Pitfalls\n- grep -c under pipefail\n## End\n",
    });
    const c1 = makeIo();
    expect(await runContextCommand(["show"], ports, c1.io)).toBe(0);
    expect(c1.out.join("\n")).toContain("No bundle generated yet");

    const c2 = makeIo();
    expect(
      await runContextCommand(["gather", "--goal", "Add OAuth", "--stage", "plan"], ports, c2.io),
    ).toBe(0);
    expect(c2.out.join("\n")).toContain("Context bundle written");

    const c3 = makeIo();
    expect(await runContextCommand(["show"], ports, c3.io)).toBe(0);
    const shown = c3.out.join("\n");
    expect(shown).toContain("Pipeline Context Bundle");
    expect(shown).toContain("grep -c under pipefail");
    expect(shown).toContain("Plan Stage Guidance");

    const c4 = makeIo();
    expect(await runContextCommand(["clear"], ports, c4.io)).toBe(0);
    expect(c4.out.join("\n")).toContain("cleared");
  });

  test("validation errors exit 1", async () => {
    const ports = makeContextPorts();
    const c1 = makeIo();
    expect(await runContextCommand(["gather"], ports, c1.io)).toBe(1);
    expect(c1.errLines.join("\n")).toContain("Must provide");

    const c2 = makeIo();
    expect(await runContextCommand(["bogus"], ports, c2.io)).toBe(1);
    expect(c2.errLines.join("\n")).toContain("Unknown command");
  });
});
