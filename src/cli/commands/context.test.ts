import { describe, expect, test } from "bun:test";
import type { ContextEnginePort } from "../../contexts/delivery";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { contextCommand } from "./context";

function makePort(): ContextEnginePort {
  let bundle: string | null = null;
  return {
    nowIso: () => "2026-01-01T00:00:00Z",
    bundlePath: () => "/tmp/repo/.claude/pipeline-artifacts/context-bundle.md",
    fetchIssueGoal: async (n) => `GitHub issue #${n}`,
    readLegacyGuide: () => "## Shell Standards\n- strict\n### Common Pitfalls\n- pipefail\n",
    readFileHotspots: () => "# File Hotspots\n(Intelligence cache not available)",
    readRecentPrs: async () => "# Recent PR Outcomes\n\n(GitHub disabled, using git log)",
    readMemorySnapshot: async () => null,
    findFilePreviews: () => [],
    readArchitectureDecisions: () =>
      "# Architecture Decision Records\n\n(No ARCHITECTURE.md found)",
    writeBundle: (md) => {
      bundle = md;
      return "/tmp/repo/.claude/pipeline-artifacts/context-bundle.md";
    },
    readBundle: () => bundle,
    clearBundle: () => {
      if (bundle === null) return false;
      bundle = null;
      return true;
    },
    emitEvent: async () => {},
  };
}

describe("context CLI command", () => {
  test("gather, show, clear lifecycle works end-to-end", async () => {
    const port = makePort();
    const io1 = captureIO();
    expect(
      await contextCommand.run(
        ["show"],
        commandContext(io1, undefined, {}, undefined, { contextEngine: port }),
      ),
    ).toBe(0);
    expect(io1.outLines.join("\n")).toContain("No bundle generated yet");

    const io2 = captureIO();
    expect(
      await contextCommand.run(
        ["gather", "--goal", "Add OAuth", "--stage", "plan"],
        commandContext(io2, undefined, {}, undefined, { contextEngine: port }),
      ),
    ).toBe(0);
    expect(io2.outLines.join("\n")).toContain("Context bundle written");

    const io3 = captureIO();
    expect(
      await contextCommand.run(
        ["show"],
        commandContext(io3, undefined, {}, undefined, { contextEngine: port }),
      ),
    ).toBe(0);
    expect(io3.outLines.join("\n")).toContain("Plan Stage Guidance");

    const io4 = captureIO();
    expect(
      await contextCommand.run(
        ["clear"],
        commandContext(io4, undefined, {}, undefined, { contextEngine: port }),
      ),
    ).toBe(0);
    expect(io4.outLines.join("\n")).toContain("Context bundle cleared");
  });

  test("validation errors exit 1", async () => {
    const port = makePort();
    const io = captureIO();
    expect(
      await contextCommand.run(
        ["gather"],
        commandContext(io, undefined, {}, undefined, { contextEngine: port }),
      ),
    ).toBe(1);
    expect(io.errLines.join("\n")).toContain("Must provide");
  });
});
