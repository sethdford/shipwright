import { describe, expect, test } from "bun:test";
import type { ChecksPort } from "../../contexts/integrations";
import { err, ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { checksCommand } from "./checks";

function makeStubPort(overrides: Partial<ChecksPort> = {}): ChecksPort {
  let storedIds: Record<string, string> = {};
  return {
    isNoGithub: () => false,
    nowIso: () => "2026-01-01T00:00:00Z",
    detectRepo: async () => ({ owner: "testowner", repo: "testrepo" }),
    checkAvailable: async () => true,
    createCheckRun: async () => ok("99887"),
    updateCheckRun: async () => ok(undefined),
    listCheckRuns: async () =>
      ok([
        {
          id: 111,
          name: "build",
          status: "completed",
          conclusion: "success",
          started_at: "2026-01-01T00:00:00Z",
          completed_at: "2026-01-01T00:05:00Z",
        },
      ]),
    saveStageRunIds: async (mapping) => {
      storedIds = { ...mapping };
    },
    loadStageRunIds: async () => ({ ...storedIds }),
    emitEvent: async () => {},
    ...overrides,
  };
}

describe("checks CLI command", () => {
  test("help prints usage and commands", async () => {
    const io = captureIO();
    const code = await checksCommand.run(
      ["--help"],
      commandContext(io, undefined, {}, undefined, { checks: makeStubPort() }),
    );
    expect(code).toBe(0);
    expect(io.outLines.join("\n")).toContain("shipwright checks");
  });

  test("list renders check runs and respects NO_GITHUB", async () => {
    const io = captureIO();
    const code = await checksCommand.run(
      ["list", "abc123"],
      commandContext(io, undefined, {}, undefined, { checks: makeStubPort() }),
    );
    expect(code).toBe(0);
    expect(io.outLines.join("\n")).toContain("Check Runs (1)");
    expect(io.outLines.join("\n")).toContain("build\tcompleted\tsuccess");

    let called = false;
    const io2 = captureIO();
    const code2 = await checksCommand.run(
      ["list", "abc123"],
      commandContext(io2, undefined, {}, undefined, {
        checks: makeStubPort({
          isNoGithub: () => true,
          listCheckRuns: async () => {
            called = true;
            return ok([]);
          },
        }),
      }),
    );
    expect(code2).toBe(0);
    expect(called).toBe(false);
  });

  test("create succeeds, handles missing args, and handles 403", async () => {
    const io = captureIO();
    const code = await checksCommand.run(
      ["create", "abc123", "shipwright/build"],
      commandContext(io, undefined, {}, undefined, { checks: makeStubPort() }),
    );
    expect(code).toBe(0);
    expect(io.outLines.join("\n")).toContain("Created check run: 99887");

    const ioMissing = captureIO();
    expect(
      await checksCommand.run(
        ["create", "abc123"],
        commandContext(ioMissing, undefined, {}, undefined, { checks: makeStubPort() }),
      ),
    ).toBe(1);

    const ioFail = captureIO();
    expect(
      await checksCommand.run(
        ["create", "abc123", "shipwright/build"],
        commandContext(ioFail, undefined, {}, undefined, {
          checks: makeStubPort({
            createCheckRun: async () => err({ kind: "failed", message: "403" }),
          }),
        }),
      ),
    ).toBe(1);
  });

  test("annotate batches 75 items into 2 PATCH calls and pipeline-start/stage-update persist IDs", async () => {
    const updates: Array<{ runId: string; payload: Record<string, unknown> }> = [];
    let counter = 1000;
    const port = makeStubPort({
      createCheckRun: async () => ok(String(counter++)),
      updateCheckRun: async (_o, _r, runId, payload) => {
        updates.push({ runId, payload });
        return ok(undefined);
      },
    });
    const annotations = JSON.stringify(
      Array.from({ length: 75 }, (_, i) => ({
        path: `file${i}.ts`,
        start_line: i + 1,
        end_line: i + 1,
        annotation_level: "warning",
        message: `msg ${i}`,
      })),
    );
    const io = captureIO();
    expect(
      await checksCommand.run(
        ["annotate", "12345", annotations],
        commandContext(io, undefined, {}, undefined, { checks: port }),
      ),
    ).toBe(0);
    expect(updates).toHaveLength(2);

    const ioStart = captureIO();
    expect(
      await checksCommand.run(
        ["pipeline-start", "abc123", '["build","test"]'],
        commandContext(ioStart, undefined, {}, undefined, { checks: port }),
      ),
    ).toBe(0);
    expect(JSON.parse(ioStart.outLines.at(-1) ?? "{}")).toEqual({ build: "1000", test: "1001" });

    const ioStage = captureIO();
    expect(
      await checksCommand.run(
        ["stage-update", "test", "completed", "success", "Tests passed"],
        commandContext(ioStage, undefined, {}, undefined, { checks: port }),
      ),
    ).toBe(0);
    expect(updates.at(-1)?.runId).toBe("1001");
  });
});
