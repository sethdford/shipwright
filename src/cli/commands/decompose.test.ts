import { describe, expect, test } from "bun:test";
import type { DecomposeAnalysis, DecomposePort } from "../../contexts/planning";
import type { DecideRequest } from "../../shared/kernel/ports";
import { err, ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { sampleDecomposeAnalysis } from "../../testing/decompose-sample";
import { decomposeCommand } from "./decompose";

const NO_USAGE = { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 1 };
const { issue_number: _, ...SPLIT } = sampleDecomposeAnalysis(42);
const SIMPLE = { ...SPLIT, complexity_score: 5, should_decompose: false, subtasks: [] };

type Answer = Omit<DecomposeAnalysis, "issue_number">;

/** A port whose Claude gives `answer`, or fails without one. */
function world(answer?: Answer, more: Partial<DecomposePort> = {}) {
  const seen = { asked: "", plans: [] as unknown[], events: [] as string[] };
  const port: DecomposePort = {
    isOffline: () => false,
    readFile: async (p) =>
      p === "/tmp/a.json"
        ? ok(JSON.stringify(sampleDecomposeAnalysis(42)))
        : err({ kind: "not_found", message: p }),
    readIssue: async () => ok({ title: "Rework the parser", body: "It is slow." }),
    repoFiles: async () => ["src/parser.ts"],
    agent: {
      decide: async <T>(req: DecideRequest<T>) => {
        seen.asked = req.data;
        if (!answer)
          return err({ kind: "auth" as const, message: "not logged in", usage: NO_USAGE });
        return ok({ value: req.schema.parse(answer), usage: NO_USAGE });
      },
    },
    savePlan: async (plan) => {
      seen.plans.push(plan);
      return ok(undefined);
    },
    saveSchedule: async (issue) => ok(`durability://planning:decompose:schedules/${issue}`),
    recordEvent: async (type) => {
      seen.events.push(type);
    },
    ...more,
  };
  const run = async (...args: string[]) => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { decompose: port });
    const code = await decomposeCommand.run(args, ctx);
    return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
  };
  return { seen, run };
}

describe("decompose CLI command", () => {
  test("analyze shows Claude's own judgement of the issue and saves nothing", async () => {
    const { run, seen } = world(SPLIT);
    const res = await run("analyze", "42");
    expect(res.code).toBe(0);
    expect(res.out).toContain('"complexity_score": 85');
    expect(seen.asked).toContain("Rework the parser");
    expect(seen.asked).toContain("src/parser.ts");
    expect(seen.plans).toEqual([]);
  });

  test("decompose saves the subtasks and claims no issues", async () => {
    const { run, seen } = world(SPLIT);
    const { code, out } = await run("decompose", "42");
    expect(code).toBe(0);
    expect(out).toContain("2. Subtask 2: Implementation phase (after 1)");
    expect(out).toContain("No GitHub issues were created");
    expect(out).not.toMatch(/#12[345]/);
    expect(seen.plans).toHaveLength(1);
    expect(await run("auto", "42")).toEqual({ code: 0, out: "", err: "" });
    expect(seen.plans).toHaveLength(2);
  });

  test("an issue that fits one pull request is left whole", async () => {
    const { run, seen } = world(SIMPLE);
    expect((await run("decompose", "7")).out).toContain("simple enough");
    expect((await run("analyze", "7")).out).toContain("simple enough");
    expect(seen.plans).toEqual([]);
    expect(seen.events).toEqual(["decompose.skipped", "decompose.analyzed"]);
  });

  test("without an answer it says why, instead of making one up", async () => {
    const silent = await world().run("decompose", "42");
    expect(silent).toMatchObject({ code: 1, out: "" });
    expect(silent.err).toContain("not logged in");
    const offline = await world(SPLIT, { isOffline: () => true }).run("analyze", "42");
    expect(offline).toMatchObject({ code: 1, out: "" });
    expect(offline.err).toContain("NO_GITHUB");
    const missing = err({ kind: "not_found" as const, message: "no such issue" });
    const gone = await world(SPLIT, { readIssue: async () => missing }).run("analyze", "42");
    expect(gone.err).toContain("no such issue");
  });

  test("refuses a split that cannot be worked on", async () => {
    const [first] = SPLIT.subtasks;
    if (!first) throw new Error("no sample");
    const one = await world({ ...SPLIT, subtasks: [first] }).run("decompose", "42");
    expect(one.err).toContain("1 subtasks");
    const loop = [1, 0].map((d) => ({ ...first, depends_on: [d] }));
    const circular = await world({ ...SPLIT, subtasks: loop }).run("decompose", "42");
    expect(circular.err).toContain("Circular dependency");
  });

  test("says when the plan could not be saved", async () => {
    const savePlan = async () => err({ kind: "transient" as const, message: "database is busy" });
    const res = await world(SPLIT, { savePlan }).run("decompose", "42");
    expect(res).toMatchObject({ code: 1, out: "" });
    expect(res.err).toContain("database is busy");
  });

  test("reads an analysis file for the schedule, the critical path and the drawing", async () => {
    const { run } = world();
    expect((await run("schedule", "/tmp/a.json", "42")).out).toContain("acyclic");
    expect((await run("critical-path", "/tmp/a.json")).out).toContain("critical_path_hours");
    expect((await run("visualize", "/tmp/a.json", "mermaid")).out).toContain("graph TD");
    expect((await run("visualize", "/tmp/none.json")).code).toBe(1);
  });

  test("help, version and wrong usage", async () => {
    const { run } = world();
    expect((await run("help")).code).toBe(0);
    expect((await run("--version")).out).toContain("5.0.0");
    for (const args of [["bogus"], ["analyze"], ["analyze", "4x"]]) {
      expect((await run(...args)).code).toBe(1);
    }
  });
});
