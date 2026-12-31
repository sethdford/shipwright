import { describe, expect, test } from "bun:test";
import type { AgentFailureKind, TaskSpec } from "../../../shared/kernel/ports";
import { err, ok } from "../../../shared/kernel/result";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import type { PatchHandoffPort } from "../patch-handoff-port";
import type { ProvenFacts } from "../repo-facts-port";
import { runPipelineCommand } from "./pipeline";

const usage = { costUsd: 0.5, inputTokens: 1, outputTokens: 1, durationMs: 1 };
const ADDED = "+++ b/a.ts\n+export const a = 1;";

interface World {
  /** How the build agent ends; without it, well. */
  readonly fails?: AgentFailureKind;
  readonly patch?: string;
  readonly testResults?: readonly boolean[];
  readonly plan?: boolean;
  readonly args?: readonly string[];
  readonly facts?: ProvenFacts;
  readonly broken?: readonly string[];
}

/** Plays a run of the thin template: what the builder was asked, and what became of its patch. */
async function runThin({
  fails,
  patch = ADDED,
  testResults,
  plan = false,
  args = [],
  facts,
  broken = [],
}: World = {}) {
  const thin = { thin: true, max_minutes: 7 };
  const stages = TEMPLATE.stages.map((s) => {
    if (s.id === "plan") return { ...s, enabled: plan };
    return s.id === "build" ? { ...s, config: thin } : s;
  });
  const template = { ...TEMPLATE, stages, acceptance: { mode: "off" } as const };
  const env = makePipelinePorts({ template, ...(testResults ? { testResults } : {}) });
  const { ports } = env;
  const asked: TaskSpec[] = [];
  const lines: string[] = [];
  const landed: string[] = [];
  let loops = 0;
  const exportAndApply: PatchHandoffPort["exportAndApply"] = async (...a) => {
    const why = a[4]?.([], patch);
    if (why) return err({ kind: "failed", message: why });
    landed.push(patch);
    return ok({ applied: true, sha: "2".repeat(40) });
  };
  const parsed = parsePipelineArgs(["start", "--goal", "Add a", "--skip-gates", ...args]);
  if (!parsed.ok) throw new Error(parsed.error);
  const ended = await runPipelineCommand(
    parsed.value,
    {
      ...ports,
      facts: {
        brokenRules: async () => broken,
        proven: async (_root, base) => (base === "main" ? (facts ?? null) : null),
      },
      handoff: { ...ports.handoff, exportAndApply, protectedPaths: async () => ["docs/adr/*"] },
      agent: {
        ...ports.agent,
        runTask: async (spec) => {
          if (!spec.prompt.startsWith("Solve the task")) return ports.agent.runTask(spec);
          asked.push(spec);
          return fails
            ? err({ kind: fails, message: `ended: ${fails}`, usage })
            : ports.agent.runTask(spec);
        },
      },
      loopRunner: {
        runBuildLoop: async () => {
          loops++;
          return ok({ output: "" });
        },
      },
    },
    (l) => lines.push(l),
  );
  return {
    code: ended.ok ? ended.value.exitCode : 1,
    asked,
    landed,
    loops,
    out: lines.join("\n"),
    costs: env.recordedCosts,
  };
}

describe("a thin build", () => {
  test("asks one agent in the clone, with the task as data, and never starts the loop", async () => {
    const r = await runThin();
    expect(r.code).toBe(0);
    expect([r.asked.length, r.loops, r.landed.length]).toEqual([1, 0, 1]);
    const [spec] = r.asked;
    expect(spec).toMatchObject({ cwd: "/tmp/scratch", timeoutMs: 420_000 });
    expect(spec?.prompt).not.toContain("Add a");
    expect(spec?.data).toContain("## Task\nAdd a");
    expect(spec?.data).toContain("docs/adr/*");
    expect(spec?.data).not.toContain("## Plan");
  });

  test("builds once, however many agents are asked for", async () => {
    expect((await runThin({ args: ["--agents", "3"] })).asked).toHaveLength(1);
  });

  test("gets the plan when the template has that stage", async () => {
    const [spec] = (await runThin({ plan: true })).asked;
    expect(spec?.data).toContain("## Plan\n# Plan");
  });

  test("hears what the tests said when they fail, and tries again", async () => {
    const r = await runThin({ testResults: [false, true] });
    expect(r.asked).toHaveLength(2);
    expect(r.asked[0]?.data).not.toContain("Failed A Check");
    expect(r.asked[1]?.data).toContain("FAIL");
  });

  test("keeps the work of an agent that ran out of time, turns or money", async () => {
    for (const fails of ["timeout", "max_turns", "budget"] as const) {
      const r = await runThin({ fails });
      expect(r.landed).toHaveLength(1);
      expect(r.out).toContain("judged as it stands");
    }
  });

  test("fails, and says why, when the agent could not work at all", async () => {
    const r = await runThin({ fails: "auth" });
    expect(r.code).not.toBe(0);
    expect(r.landed).toEqual([]);
    expect(r.out).toContain("ended: auth");
  });

  test("refuses a patch with a secret, or one that deletes far more than was asked", async () => {
    const secret = `+const k = "ghp_${"a1B2".repeat(9)}";`;
    const wipe = Array(500).fill("-gone").join("\n");
    for (const patch of [secret, wipe]) {
      const r = await runThin({ patch });
      expect(r.landed).toEqual([]);
      expect(r.out).toContain("the change is refused");
      expect(r.code).not.toBe(0);
    }
  });
});

test("the builder is told what works, and a proven test command wins over a guessed one", async () => {
  const facts = { testCmd: "make proven", note: "## What Works In This Repository\n- Test: ok" };
  const known = await runThin({ facts });
  expect(known.asked[0]?.data).toContain("The whole suite runs with: make proven");
  expect(known.asked[0]?.data).toContain("## What Works In This Repository");
  const given = await runThin({ facts, args: ["--test-cmd", "make mine"] });
  expect(given.asked[0]?.data).toContain("The whole suite runs with: make mine");
  const unknown = await runThin();
  expect(unknown.asked[0]?.data).not.toContain("What Works");
});

test("a change that breaks a rule goes back to the builder once, and then to the reviewers", async () => {
  const { code, asked, out } = await runThin({ broken: ["rule-no-six: a.py imports six."] });
  expect(asked).toHaveLength(2);
  expect(asked[1]?.data).toContain("- rule-no-six: a.py imports six.");
  expect(out).toContain("breaks 1 of this repository's rules");
  expect(code).toBe(0);
});
