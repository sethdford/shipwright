import { describe, expect, test } from "bun:test";
import { type DecomposePort, mockDecomposeAnalysis } from "../../contexts/planning";
import { err, ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { decomposeCommand } from "./decompose";

function fakeDecomposePort(files: Readonly<Record<string, string>> = {}): DecomposePort {
  return {
    isOffline: () => true,
    readFile: async (p) =>
      files[p] !== undefined ? ok(files[p]) : err({ kind: "not_found", message: p }),
    analyzeRemoteIssue: async (n) => ok(mockDecomposeAnalysis(n)),
    savePlan: async () => ok(["123", "124", "125"]),
    saveSchedule: async (issue) => ok(`durability://planning:decompose:schedules/${issue}`),
    recordEvent: async () => {},
  };
}

describe("decompose CLI command", () => {
  test("supports help, version, analyze, decompose, auto, schedule, critical-path, visualize, and errors", async () => {
    const analysis = JSON.stringify(mockDecomposeAnalysis(42));
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, {
      decompose: fakeDecomposePort({ "/tmp/a.json": analysis }),
    });

    expect(await decomposeCommand.run(["help"], ctx)).toBe(0);
    expect(await decomposeCommand.run(["--version"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain("4.1.0");

    expect(await decomposeCommand.run(["bogus"], ctx)).toBe(1);
    expect(await decomposeCommand.run(["analyze"], ctx)).toBe(1);
    expect(await decomposeCommand.run(["analyze", "42"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain('"complexity_score": 85');

    expect(await decomposeCommand.run(["decompose", "42"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain("Decomposing");

    expect(await decomposeCommand.run(["auto", "42"], ctx)).toBe(0);

    expect(await decomposeCommand.run(["schedule", "/tmp/a.json", "42"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain("acyclic");

    expect(await decomposeCommand.run(["critical-path", "/tmp/a.json"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain("critical_path_hours");

    expect(await decomposeCommand.run(["visualize", "/tmp/a.json", "mermaid"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain("graph TD");
  });
});
