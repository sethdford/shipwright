import { expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import type {
  DecomposedTaskSpec,
  PipelineBuildLoopRequest,
  PipelinePorts,
} from "../pipeline-ports";
import { runPipelineCommand } from "./pipeline";

type LoopResult = Awaited<ReturnType<PipelinePorts["loopRunner"]["runBuildLoop"]>>;

const task = (id: string, dependsOn: readonly string[] = []): DecomposedTaskSpec => ({
  id,
  title: `Make ${id}`,
  description: `The ${id} part`,
  dependsOn,
});
const TWO = [task("task-1"), task("task-2")];

interface Situation {
  readonly tasks?: readonly DecomposedTaskSpec[];
  readonly flags?: readonly string[];
  /** Files that the branch already changes. */
  readonly changed?: readonly string[];
  readonly loop?: (req: PipelineBuildLoopRequest) => LoopResult;
  readonly hiddenPass?: boolean;
}

/** Runs intake and build. Returns what the loops were asked, where patches came from, and the output. */
async function build(s: Situation) {
  const stages = TEMPLATE.stages.filter((t) => ["intake", "build"].includes(t.id));
  const { ports } = makePipelinePorts({ template: { ...TEMPLATE, stages } });
  const loops: PipelineBuildLoopRequest[] = [];
  const said: string[] = [];
  const asked: boolean[] = [];
  const landed: string[] = [];
  const cleaned: string[] = [];
  let clones = 0;
  const all: PipelinePorts = {
    ...ports,
    git: {
      ...ports.git,
      changedFiles: async () => (landed.length > 0 ? ["src/a.ts"] : (s.changed ?? [])),
      diffText: async (dir) =>
        `diff --git a/${dir}.ts b/${dir}.ts\n--- /dev/null\n+++ b/${dir}.ts\n@@ -0,0 +1 @@\n+x\n`,
    },
    handoff: {
      prepare: async () => ok(`clone-${++clones}`),
      carryOver: async (_repo, _base, dir, head) => ok(`${dir} on ${head}`),
      exportAndApply: async (_repo, _base, dir) => {
        landed.push(dir);
        return ok({ applied: true, sha: `sha-${landed.length}` });
      },
      cleanup: async (dir) => void cleaned.push(dir),
    },
    loopRunner: {
      runBuildLoop: async (req) => {
        loops.push(req);
        return s.loop?.(req) ?? ok({ output: "built", costUsd: 0.5 });
      },
    },
    intelligence: {
      gateUntrusted: () => ({ allowed: true }),
      ...ports.intelligence,
      loadDecomposedDag: async (_repo, _issue, kept) => {
        asked.push(kept);
        return s.tasks ?? [];
      },
      verifyHiddenHoldouts: async () => {
        const passed = s.hiddenPass ?? true;
        return { passed, totalCases: 1, passedCases: passed ? 1 : 0, output: "" };
      },
    },
  };
  const argv = ["start", "--goal", "Ship it", "--skip-gates", "--self-heal", "0", "--no-github"];
  const cmd = parsePipelineArgs([...argv, ...(s.flags ?? [])], {});
  if (!cmd.ok) throw new Error(cmd.error);
  const res = await runPipelineCommand(cmd.value, all, (line) => said.push(line));
  const exitCode = res.ok ? res.value.exitCode : 1;
  return { exitCode, loops, landed, cleaned, asked, said: said.join("\n") };
}

test("subtasks land one after the other, and the whole goal is built on top of them", async () => {
  const run = await build({ tasks: TWO, flags: ["--parallel"] });
  expect(run.exitCode).toBe(0);
  expect(run.asked).toEqual([true]);
  expect(run.loops).toHaveLength(3);
  // The second patch of the wave is made again for the head that the first one left.
  expect(run.landed).toEqual(["clone-1", "clone-2 on sha-1", "clone-3"]);
  expect(run.loops[0]?.goal).toContain("Subtask task-1: Make task-1");
  expect(run.loops[0]?.goal).toContain("The whole goal, for context:\n# Goal\nShip it");
  expect(run.loops[2]?.goal).toContain("- task-1: Make task-1\n- task-2: Make task-2");
  expect(run.cleaned.sort()).toEqual(["clone-1", "clone-2", "clone-2 on sha-1", "clone-3"]);
  expect(run.said).toContain("2 of 2 subtasks landed");
});

test("a subtask that fails is left to the build that follows", async () => {
  const run = await build({
    tasks: TWO,
    loop: ({ goal }) =>
      goal.startsWith("Subtask task-1")
        ? err({ kind: "failed", message: "its tests fail" })
        : ok({ output: "built", costUsd: 0.5 }),
  });
  expect(run.exitCode).toBe(0);
  expect(run.loops[2]?.goal).toContain("still to do\n- task-1: Make task-1 (its tests fail)");
});

test("a refused account ends the stage before the next build", async () => {
  const refused = { kind: "failed", message: "sign-in refused", agentFailure: "auth" } as const;
  const run = await build({ tasks: TWO, loop: () => err(refused) });
  expect(run.exitCode).toBe(1);
  expect(run.loops).toHaveLength(2);
  expect(run.landed).toEqual([]);
});

test("without subtasks to build the goal is built in one piece, and the run says why", async () => {
  const none = await build({ flags: ["--parallel"] });
  expect(none.loops).toHaveLength(1);
  expect(none.said).toContain("No subtasks are kept for this issue");
  const circle = await build({ tasks: [task("a", ["b"]), task("b", ["a"])] });
  expect(circle.loops).toHaveLength(1);
  expect(circle.said).toContain("cannot be put in order");
  const usual = await build({});
  expect(usual.asked).toEqual([false]);
  expect(usual.said).not.toContain("subtasks");
});

test("a branch that has changes already is not cut into subtasks again", async () => {
  const run = await build({ tasks: TWO, changed: ["src/a.ts"] });
  expect(run.loops).toHaveLength(1);
});

test("a change that fails the hidden tests fails the build, with or without subtasks", async () => {
  for (const tasks of [[], TWO]) {
    const run = await build({ tasks, hiddenPass: false });
    expect(run.exitCode).toBe(1);
    expect(run.said).toContain("Hidden tests failed (1 files)");
  }
});
