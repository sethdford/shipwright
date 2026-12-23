import { describe, expect, test } from "bun:test";
import type { TaskSpec } from "../../../shared/kernel/ports";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";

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
});
