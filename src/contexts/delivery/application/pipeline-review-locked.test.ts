import { describe, expect, test } from "bun:test";
import type { TaskSpec } from "../../../shared/kernel/ports";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import type { PipelineState } from "../domain/pipeline-types";
import { runPipelineCommand } from "./pipeline";
import type { StageContext } from "./pipeline-stage-intake";
import { judgeMerge } from "./pipeline-stage-merge";

describe("the reviewer is told which tests are locked", () => {
  test("a locked acceptance test is named in the review data as one the builder cannot change", async () => {
    const env = makePipelinePorts();
    env.artifacts.set(
      "/repo/.claude/pipeline-artifacts/acceptance-lock.json",
      JSON.stringify({ tests: [{ path: "src/fmt.acceptance.test.ts" }] }),
    );
    const seen: TaskSpec[] = [];
    const run = env.ports.agent.runTask.bind(env.ports.agent);
    env.ports.agent.runTask = (req) => {
      seen.push(req);
      return run(req);
    };
    const args = parsePipelineArgs(["start", "--goal", "Add JWT", "--skip-gates"]);
    if (!args.ok) throw new Error(args.error);
    const res = await runPipelineCommand(args.value, env.ports, () => {});
    expect(res.ok && res.value.status === "complete").toBe(true);
    const review = seen.find((r) => r.prompt.includes("VERDICT"));
    expect(review?.data).toContain("- src/fmt.acceptance.test.ts");
    expect(review?.data).toContain("the builder cannot change them");
  });

  test("a [Locked] finding does not fail the review; it is kept for the merge stage", async () => {
    const reviewSummary =
      "# Review\n- [Locked] src/x.test.ts expects the wrong text\nVERDICT: APPROVE";
    const env = makePipelinePorts({ reviewSummary });
    const out: string[] = [];
    const args = parsePipelineArgs(["start", "--goal", "Add JWT", "--skip-gates"]);
    if (!args.ok) throw new Error(args.error);
    const res = await runPipelineCommand(args.value, env.ports, (l) => out.push(l));
    expect(res.ok && res.value.status === "complete").toBe(true);
    expect(out.join("\n")).toContain(
      "⚠ Review questions a locked acceptance test: [Locked] src/x.test.ts expects the wrong text",
    );
  });

  test("the merge stage waits for a person when review questioned a locked test", async () => {
    const state = { stages: [], lockedTestConcern: "[Locked] src/x.test.ts is wrong" };
    const git = { headSha: async () => ({ ok: false }) };
    const ctx = { ports: { git } } as unknown as StageContext;
    const verdict = await judgeMerge(state as unknown as PipelineState, "a".repeat(40), ctx);
    expect(verdict.allowed).toBe(false);
    expect(verdict.reasons).toEqual([
      "the review questions a locked acceptance test: [Locked] src/x.test.ts is wrong",
    ]);
  });
});
