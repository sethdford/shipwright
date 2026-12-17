import { describe, expect, test } from "bun:test";
import type { TriagePort } from "../../contexts/planning";
import { err, ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { triageCommand } from "./triage";

function fakeTriagePort(offline = false): TriagePort {
  return {
    unavailableReason: () => (offline ? "GitHub access disabled (NO_GITHUB=1)" : null),
    viewIssue: async (issue) =>
      ok({
        number: issue,
        title: "Fix security vulnerability in auth",
        body: "Critical exploit in login",
        labels: ["bug"],
      }),
    listOpenIssues: async () =>
      ok([
        {
          number: "10",
          title: "Critical security bug",
          body: "",
          labels: ["type:security", "complexity:simple", "priority:high"],
        },
      ]),
    addLabels: async () => ok(undefined),
    tryRecruitTeam: async () => null,
    recordEvent: async () => {},
  };
}

describe("triage CLI command", () => {
  test("supports help, unknown command, offline guard, analyze, team, prioritize, and report", async () => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { triage: fakeTriagePort(false) });
    expect(await triageCommand.run(["help"], ctx)).toBe(0);
    expect(io.outLines.join("\n")).toContain("SUBCOMMANDS");

    expect(await triageCommand.run(["bogus"], ctx)).toBe(1);
    expect(io.errLines.join("\n")).toContain("Unknown subcommand");

    expect(await triageCommand.run(["analyze", "42"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain('"type": "security"');

    expect(await triageCommand.run(["team", "42"], ctx)).toBe(0);
    expect(io.outLines.at(-1)).toContain('"pipeline_template"');

    expect(await triageCommand.run(["prioritize"], ctx)).toBe(0);
    expect(await triageCommand.run(["report"], ctx)).toBe(0);

    const offIo = captureIO();
    const offCtx = commandContext(offIo, undefined, {}, undefined, {
      triage: fakeTriagePort(true),
    });
    expect(await triageCommand.run(["analyze", "42"], offCtx)).toBe(1);
    expect(offIo.errLines.join("\n")).toContain("disabled");
    expect(await triageCommand.run(["team", "42"], offCtx)).toBe(0);
    expect(offIo.outLines.join("\n")).toContain('"source": "heuristic"');
  });

  test("handles fetch failures cleanly", async () => {
    const io = captureIO();
    const port: TriagePort = {
      ...fakeTriagePort(false),
      viewIssue: async () => err({ kind: "failed", message: "not found" }),
    };
    const ctx = commandContext(io, undefined, {}, undefined, { triage: port });
    expect(await triageCommand.run(["analyze", "999"], ctx)).toBe(1);
  });
});
