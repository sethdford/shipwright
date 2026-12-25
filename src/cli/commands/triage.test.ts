import { describe, expect, test } from "bun:test";
import type { TriagePort } from "../../contexts/planning";
import type { DecideRequest } from "../../shared/kernel/ports";
import { err, ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { triageCommand } from "./triage";

const usage = { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 1 };
const noAnswer = async () => err({ kind: "auth" as const, message: "not logged in", usage });

function fakeTriagePort(offline = false): TriagePort {
  return {
    agent: { decide: noAnswer },
    refusal: () => null,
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

  const JUDGED = {
    ...{ type: "feature", complexity: "epic", risk: "high", effort: "xl" },
    reasoning: "It asks for a new sign-in.",
  };
  const withClaude = (more: Partial<TriagePort> = {}) => {
    const seen = { asked: [] as string[], labels: [] as string[] };
    const port: TriagePort = {
      ...fakeTriagePort(false),
      agent: {
        decide: async <T>({ data, schema }: DecideRequest<T>) => {
          seen.asked.push(data);
          return ok({ value: schema.parse(JUDGED), usage });
        },
      },
      addLabels: async (_issue, labels) => {
        seen.labels.push(...labels);
        return ok(undefined);
      },
      ...more,
    };
    const run = async (...args: string[]) => {
      const io = captureIO();
      await triageCommand.run(args, commandContext(io, undefined, {}, undefined, { triage: port }));
      return io.outLines.join("\n");
    };
    return { seen, run };
  };

  test("--ai has Claude read the issue, and only --ai does", async () => {
    const { seen, run } = withClaude();
    expect(JSON.parse(await run("analyze", "42"))).not.toHaveProperty("source");
    expect(seen.asked).toEqual([]);
    const analysis = JSON.parse(await run("analyze", "--ai", "42"));
    expect(analysis).toMatchObject({ ...JUDGED, source: "claude", issue: "42" });
    expect(seen.asked[0]).toContain("Critical exploit in login");
    await run("--ai", "label", "42");
    const labels = ["type:feature", "complexity:epic", "priority:high", "effort:xl", "risk:high"];
    expect(seen.labels).toEqual(labels);
    await run("batch", "--ai");
    expect(seen.labels).toEqual([...labels, ...labels]);
  });

  test("without an answer, and for an issue that gives orders, the word rules decide", async () => {
    const silent = withClaude({ agent: { decide: noAnswer } });
    const analysis = JSON.parse(await silent.run("analyze", "--ai", "42"));
    expect(analysis).toMatchObject({ type: "security", source: "rules" });
    expect(analysis.reasoning).toContain("not logged in");
    const { seen, run } = withClaude({ refusal: () => "untrusted input refused" });
    expect(JSON.parse(await run("analyze", "--ai", "42"))).toMatchObject({ source: "rules" });
    expect(seen.asked).toEqual([]);
  });
});
