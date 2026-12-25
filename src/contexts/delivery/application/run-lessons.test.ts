import { describe, expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { type FakePipelineOptions, makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import type { RunLessonsPort, RunRepair } from "../lesson-ports";
import type { PipelineBuildLoopRequest, PipelinePorts } from "../pipeline-ports";
import { runPipelineCommand } from "./pipeline";

function fakeLessons() {
  const repairs: RunRepair[] = [];
  const failures: string[] = [];
  const results: Parameters<RunLessonsPort["finished"]>[1][] = [];
  const attempts: unknown[] = [];
  const port: RunLessonsPort = {
    lastAttempt: async (_run, issue) => `LAST RUN ON ${issue} FAILED`,
    attemptEnded: async (_run, issue, failure) => {
      attempts.push({ issue, failure });
    },
    recall: async (_run, q) => (q.error ? `LESSON FOR ERROR ${q.error}` : `LESSON FOR ${q.task}`),
    checkFailed: async (_run, { error }) => {
      failures.push(error);
    },
    repaired: async (_run, r) => {
      repairs.push(r);
    },
    finished: async (_run, r) => {
      results.push(r);
    },
  };
  return { port, attempts, repairs, failures, results };
}

async function run(args: readonly string[], opts: FakePipelineOptions, changed = ["src/a.ts"]) {
  const env = makePipelinePorts(opts);
  const lessons = fakeLessons();
  const builds: PipelineBuildLoopRequest[] = [];
  const ports: PipelinePorts = {
    ...env.ports,
    lessons: lessons.port,
    git: { ...env.ports.git, changedFiles: async () => changed },
    loopRunner: {
      runBuildLoop: async (req) => {
        builds.push(req);
        const output = `  Agent: ok — repaired by build ${builds.length} LOOP_COMPLETE\n✓ done`;
        return ok({ output });
      },
    },
  };
  const parsed = parsePipelineArgs(["start", "--goal", "Add JWT", "--skip-gates", ...args]);
  if (!parsed.ok) throw new Error(parsed.error);
  const res = await runPipelineCommand(parsed.value, ports, () => {});
  return { ...lessons, builds, status: res.ok && res.value.status };
}

describe("the pipeline learns", () => {
  test("a repair that made the failed gate pass", async () => {
    const r = await run(["--self-heal", "1"], { testResults: [false, true] });
    expect(r.status).toBe("complete");
    expect(r.repairs).toMatchObject([
      { stage: "test", fix: "repaired by build 2", files: ["src/a.ts"] },
    ]);
    expect(r.repairs[0]?.error).toContain("FAIL");
    expect(r.results).toMatchObject([{ success: true, repairs: 1 }]);
  });

  test("nothing from a failure that was never repaired", async () => {
    const r = await run(["--self-heal", "1"], { testResults: [false] });
    expect(r.status).toBe("failed");
    expect(r.repairs).toEqual([]);
    expect(r.failures).toHaveLength(2);
    expect(r.results).toMatchObject([{ success: false }]);
  });

  test("nothing when the gate passed without a change", async () => {
    const opts = { testResults: [false, true], patches: [true, false] };
    expect((await run(["--self-heal", "1"], opts)).repairs).toEqual([]);
  });

  test("nothing from a first-time success", async () => {
    const r = await run([], {});
    expect([r.repairs, r.failures]).toEqual([[], []]);
  });

  test("and gives the build lessons for the task, then for the failure", async () => {
    const { builds } = await run(["--self-heal", "1"], { testResults: [false, true] });
    expect(builds[0]?.goal).toContain("LESSON FOR Add JWT");
    expect(builds[1]?.goal).toContain("LESSON FOR ERROR");
    expect(builds[0]?.lessonRun?.repoRoot).toBe("/repo");
  });
});

describe("a new run on an issue", () => {
  const issue = ["--issue", "7", "--no-github"];

  test("is told how the last run failed, before anything else", async () => {
    const { builds } = await run(issue, {});
    expect(builds[0]?.goal).toContain("LAST RUN ON 7 FAILED");
  });

  test("leaves its own failure, with the repair that did not help, to the next run", async () => {
    const r = await run([...issue, "--self-heal", "1"], { testResults: [false] });
    expect(r.attempts).toMatchObject([
      { issue: "7", failure: { stage: "test", tried: "repaired by build 2", files: ["src/a.ts"] } },
    ]);
  });

  test("clears it by succeeding", async () => {
    expect((await run(issue, {})).attempts).toEqual([{ issue: "7", failure: null }]);
  });

  test("is not asked for without an issue", async () => {
    const r = await run([], {});
    expect(r.attempts).toEqual([]);
    expect(r.builds[0]?.goal).not.toContain("LAST RUN");
  });
});
