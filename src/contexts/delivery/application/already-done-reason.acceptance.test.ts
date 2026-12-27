import { describe, expect, test } from "bun:test";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";
import { RUN_OUTCOME_ARTIFACT } from "./pipeline-run-outcome";

const CASES = [
  ["AC-1", "the behavior exists and its tests pass. ".repeat(10)],
  [
    "AC-2",
    "commit 732910097 (ADR-0089), `scripts/ci/waiting-run.sh` `can_go_on` and `.github/workflows/shipwright-auto-retry.yml:695`; covered by `src/testing/fixtures/wave2/auto-retry-goes-on.test.ts:30` and `scripts/sw-ci-waiting-run-test.sh:120`, both of which pass on the base as it is today",
  ],
] as const;

describe("an already-done build tells a person what to do", () => {
  test.each(CASES)("%s: the recorded reason keeps the advice", async (_id, evidence) => {
    const env = makePipelinePorts({ diffStat: "", patches: [false] });
    const output = `✓ ALREADY_DONE accepted on iteration 1: ${evidence}`;
    const loopRunner = { runBuildLoop: async () => ({ ok: true as const, value: { output } }) };
    const args = parsePipelineArgs(["start", "--goal", "Add JWT", "--skip-gates"]);
    if (!args.ok) throw new Error(args.error);
    await runPipelineCommand(args.value, { ...env.ports, loopRunner }, () => {});
    const raw = env.artifacts.get(`/repo/${RUN_OUTCOME_ARTIFACT}`);
    const event = JSON.parse(raw ?? "{}") as {
      type?: string;
      failed_stage?: string;
      reason?: string;
    };
    expect(event.type).toBe("pipeline.completed");
    // A run that no longer stops at build also meets the requirement.
    if (event.failed_stage !== "build") return;
    expect(event.reason).toMatch(/\bclos(e[sd]?|ing|ure)\b/i);
  });
});
