import { describe, expect, test } from "bun:test";
import type { FixPort } from "../../contexts/orchestration";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { fixCommand } from "./fix";

function makeFakeFix(): { port: FixPort; states: Map<string, string>; events: string[] } {
  const states = new Map<string, string>();
  const events: string[] = [];
  const port: FixPort = {
    homeDir: () => "/home/u",
    fixDir: () => "/home/u/.shipwright",
    readTextFile: (p) => states.get(p) ?? null,
    dirExists: (p) => p.startsWith("/repos/"),
    isGitRepo: (p) => p !== "/repos/nongit",
    listSessionStateFiles: () => [...states.keys()].sort().reverse(),
    ensureDir: () => {},
    writeStateFile: (p, s) => {
      states.set(p, s);
    },
    writeRepoLog: () => {},
    runRepoPipeline: async () => ({
      ok: true,
      logOutput: "https://github.com/org/repo/pull/42",
      durationSecs: 2,
    }),
    emitEventLine: async (type) => {
      events.push(type);
    },
    nowIso: () => "2026-01-01T00:00:00Z",
    nowEpoch: () => 1700000000,
  };
  return { port, states, events };
}

describe("fix CLI command", () => {
  test("dry-run prints commands without creating state, live run records state and events", async () => {
    const fake = makeFakeFix();
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { fix: fake.port });

    expect(
      await fixCommand.run(["Update lodash", "--repos", "/repos/api,/repos/web", "--dry-run"], ctx),
    ).toBe(0);
    expect(io.outLines.join("\n")).toContain("Dry run");
    expect(fake.states.size).toBe(0);

    expect(await fixCommand.run(["Update lodash", "--repos", "/repos/api"], ctx)).toBe(0);
    expect(fake.states.size).toBe(1);
    expect(fake.events).toContain("fix.started");
    expect(fake.events).toContain("fix.completed");

    expect(await fixCommand.run(["--status"], ctx)).toBe(0);
    expect(io.outLines.join("\n")).toContain("Fix Sessions");
  });
});
