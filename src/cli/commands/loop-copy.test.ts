import { expect, test } from "bun:test";
import type { PipelineBuildLoopRequest } from "../../contexts/delivery";
import type { DecomposePort } from "../../contexts/planning";
import type { DecideRequest } from "../../shared/kernel/ports";
import { err, ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { fakeLoopPorts } from "../../testing/fake-loop-ports";
import { makePipelinePorts } from "../../testing/fake-pipeline-ports";
import { loopCommand } from "./loop";

const BASE = "a".repeat(40);
const LATER = "b".repeat(40);
const USAGE = { costUsd: 1, inputTokens: 1, outputTokens: 1, durationMs: 1 };
const part = (title: string, depends_on: number[] = []) => ({
  title,
  description: `Do ${title}`,
  acceptance_criteria: [`${title} works`],
  test_approach: "unit",
  depends_on,
  estimated_hours: 1,
});
const answer = (...subtasks: ReturnType<typeof part>[]) => ({
  complexity_score: 50,
  estimated_hours: 2,
  should_decompose: subtasks.length > 0,
  reasoning: "Because of the files.",
  subtasks,
});

interface World {
  /** What Claude makes of the goal; an error when missing. */
  readonly cut?: ReturnType<typeof answer>;
  readonly status?: string;
  /** The person commits while the loop works. */
  readonly moved?: boolean;
  readonly says?: string;
  readonly refuses?: string;
  readonly untested?: boolean;
}

function world(w: World = {}) {
  const did: string[] = [];
  const asked: { instructions: string; data: string; folder?: string }[] = [];
  const parts: PipelineBuildLoopRequest[] = [];
  let folderHeads = 0;
  const { ports: loop } = fakeLoopPorts({
    responses: [w.says ?? "LOOP_COMPLETE"],
    git: {
      repoRoot: async (cwd) => ok(cwd),
      statusShort: async () => w.status ?? "?? new.txt",
      headSha: async (cwd) => ok(cwd === "/repo" && folderHeads++ > 0 && w.moved ? LATER : BASE),
    },
  });
  let copies = 0;
  const base = makePipelinePorts({}).ports;
  const pipeline = {
    ...base,
    git: { ...base.git, detectTestCmd: async () => (w.untested ? "" : "bun test") },
    handoff: {
      prepare: async (from: string) => ok(from === "/repo" ? "/copy" : `/part-${++copies}`),
      carryOver: async (to: string) => ok(to === "/repo" ? "/moved" : `/part-${++copies}`),
      exportAndApply: async (to: string, sha: string, from: string, message: string) => {
        did.push(`${from} to ${to} on ${sha[0]}: ${message}`);
        return to === "/repo" && w.refuses
          ? err({ kind: "failed" as const, message: w.refuses })
          : ok({ applied: true, sha });
      },
      cleanup: async (dir: string) => {
        did.push(`deleted ${dir}`);
      },
    },
    loopRunner: {
      runBuildLoop: async (req: PipelineBuildLoopRequest) => {
        parts.push(req);
        return ok({ output: "built", costUsd: 0.5 });
      },
    },
  };
  const decompose = {
    repoFiles: async (folder?: string) => [`files of ${folder}`],
    agent: {
      decide: async <T>(req: DecideRequest<T>) => {
        asked.push(req);
        if (!w.cut) return err({ kind: "auth" as const, message: "not logged in", usage: USAGE });
        return ok({ value: req.schema.parse(w.cut), usage: USAGE });
      },
    },
  } as unknown as DecomposePort;
  const run = async (...args: string[]) => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { loop, pipeline, decompose });
    const code = await loopCommand.run(["Add a and b", ...args], ctx);
    return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
  };
  return { did, asked, parts, run };
}

test("--worktree works in a copy, and lands the result in the folder", async () => {
  const w = world();
  const r = await w.run("--worktree");
  expect(r.code).toBe(0);
  expect(w.asked).toEqual([]);
  expect(w.did).toEqual(["/copy to /repo on a: feat: Add a and b", "deleted /copy"]);
  expect(r.out).toContain("✓ Landed in /repo as aaaaaaaa");
});

test("the project's own tests judge the work, unless the person names others", async () => {
  const w = world();
  expect((await w.run()).out).toContain("Each round has to pass `bun test`");
  expect((await w.run("--test-cmd", "make check")).out).not.toContain("Each round");
  const none = await world({ untested: true }).run();
  expect(none.err).toContain("No tests were found");
});

test("a commit that the person made meanwhile stays under the result", async () => {
  const w = world({ moved: true });
  expect((await w.run("--worktree")).code).toBe(0);
  expect(w.did).toEqual([
    "/moved to /repo on b: feat: Add a and b",
    "deleted /moved",
    "deleted /copy",
  ]);
});

test("the copy stays when the work was not accepted, or did not land", async () => {
  const idle = world({ says: "I cannot do this." });
  const r = await idle.run("--worktree", "--max-iterations", "2");
  expect(r.code).toBe(1);
  expect(r.out).toContain("The copy stays: /copy");
  expect(idle.did).toEqual([]);
  const refused = world({ refuses: "protected path: config/policy.json" });
  const said = await refused.run("--worktree");
  expect(said.err).toContain("did not land: protected path: config/policy.json");
  expect(said.out).toContain("The copy stays: /copy");
});

test("changes that are not committed are not left out in silence", async () => {
  const r = await world({ status: "M src/a.ts" }).run("--worktree");
  expect(r.code).toBe(1);
  expect(r.err).toContain("Commit or stash your changes first");
});

test("a checklist that cannot be read stops the run before a copy or an agent", async () => {
  for (const flags of [["--worktree"], ["--agents", "2"]]) {
    const w = world({ cut: answer(part("a"), part("b")) });
    const r = await w.run("--definition-of-done", "/nofile", ...flags);
    expect(r.code).toBe(1);
    expect(r.err).toContain("--definition-of-done needs a readable file: /nofile");
    expect([w.asked, w.parts, w.did]).toEqual([[], [], []]);
    expect(r.out).not.toContain("Working in a copy");
  }
});

test("--roles cuts the goal, and each part gets an agent and a share of the budget", async () => {
  const w = world({ cut: answer(part("api"), part("ui", [0])) });
  const r = await w.run("--roles", "api,ui", "--max-cost", "7", "--max-turns", "9");
  expect(r.code).toBe(0);
  expect(w.asked[0]?.instructions).toContain('["api","ui"]');
  expect(w.asked[0]?.data).toContain("## Goal\nAdd a and b");
  expect(w.asked[0]?.data).toContain("files of /copy");
  expect(w.parts.map((p) => p.goal.split("\n")[0])).toEqual([
    "Subtask part-1: api",
    "Subtask part-2: ui",
  ]);
  expect(w.parts[0]).toMatchObject({
    maxCostUsd: 2,
    maxTurns: 9,
    model: "opus",
    fallbackModel: "sonnet",
    testCmd: "bun test",
  });
  expect(w.parts[0]?.goal).toContain("- api works");
  expect(r.out).toContain("Building 2 subtasks in 2 waves");
  expect(w.did.filter((d) => d.includes("to /copy"))).toHaveLength(2);
  expect(w.did.at(-1)).toBe("deleted /copy");
});

test("one agent builds a goal that is not worth cutting, or that Claude did not cut", async () => {
  const small = world({ cut: answer() });
  const r = await small.run("--agents", "3");
  expect([r.code, small.parts.length]).toEqual([0, 0]);
  expect(r.out).toContain("Because of the files.\n  One agent builds it");
  const none = await world().run("--agents", "3");
  expect(none.code).toBe(0);
  expect(none.out).toContain("No usable parts (not logged in), so one agent builds it");
});

test("nothing more is built once the parts have spent the budget", async () => {
  const r = await world({ cut: answer(part("a"), part("b")) }).run(
    "--agents",
    "2",
    "--max-cost",
    "2",
  );
  expect(r.code).toBe(1);
  expect(r.err).toContain("The parts used up the $2");
});

test("--verbose shows all that the agent said; --max-restarts says that it does nothing", async () => {
  const w = world({ says: `${"long ".repeat(100)}\nlast line\nLOOP_COMPLETE` });
  const r = await w.run("--worktree", "--verbose", "--max-restarts", "2");
  expect(r.out).toContain("\n    last line\n    LOOP_COMPLETE");
  expect(r.err).toContain("--max-restarts has no effect");
});
