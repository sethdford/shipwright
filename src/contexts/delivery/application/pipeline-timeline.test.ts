import { expect, test } from "bun:test";
import { TRIAL_FILE } from "../../../shared/kernel/model-trial";
import { pastRuns } from "../../../shared/kernel/past-runs";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";
import { RUN_OUTCOME_ARTIFACT } from "./pipeline-run-outcome";

async function finished(trial: string | null, ...more: string[]) {
  const env = makePipelinePorts();
  if (trial !== null) env.artifacts.set(`/repo/${TRIAL_FILE}`, trial);
  const lines: string[] = [];
  const args = parsePipelineArgs(["start", "--goal", "Add JWT", "--skip-gates", ...more]);
  if (!args.ok) throw new Error(args.error);
  await runPipelineCommand(args.value, env.ports, (line) => void lines.push(line));
  const event = JSON.parse(env.artifacts.get(`/repo/${RUN_OUTCOME_ARTIFACT}`) ?? "{}") as RunEvent;
  return { event, text: lines.join("\n") };
}
const trial = JSON.stringify({ id: "build-haiku", stage: "build", model: "haiku", runs: 20 });

test("the event that outlives a run says what each stage took, and later runs can read it", async () => {
  const { event } = await finished(null);
  const timeline = event.timeline as { stage: string; model?: string }[];
  expect(timeline.map((s) => s.stage)).toEqual(["intake", "plan", "build", "test", "review", "pr"]);
  const { model } = timeline.find((s) => s.stage === "build") ?? {};
  expect(model).toBeTruthy();
  // No agent works in the test stage.
  expect(timeline.find((s) => s.stage === "test")).not.toHaveProperty("model");
  const [run] = pastRuns([{ ...event, ts_epoch: event.ts_epoch ?? 1 }]);
  expect(run).toMatchObject({ shipped: true, template: "standard" });
  expect(run?.stages).toHaveLength(6);
  expect(event).not.toHaveProperty("trial");
});

test("a run takes a side in the trial of its repository, and says so", async () => {
  const seen = new Map<string, string | undefined>();
  for (let i = 0; i < 40 && seen.size < 2; i++) {
    const { event, text } = await finished(trial);
    const { id, arm } = event.trial as { id: string; arm: string };
    const timeline = event.timeline as { stage: string; model?: string }[];
    expect(id).toBe("build-haiku");
    expect(text).toContain("Trial build-haiku: build uses");
    seen.set(arm, timeline.find((s) => s.stage === "build")?.model);
  }
  expect(seen.get("other")).toBe("haiku");
  expect(seen.get("usual")).not.toBe("haiku");
});

test("a broken trial changes nothing, and neither does one that --model overrules", async () => {
  const broken = await finished("{");
  expect(broken.event).not.toHaveProperty("trial");
  expect(broken.text).toContain("No trial: .shipwright/trial.json is not valid JSON");
  const forced = await finished(trial, "--model", "opus");
  expect(forced.event).not.toHaveProperty("trial");
  expect(forced.text).toContain("--model decides");
});
