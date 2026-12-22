import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { OutcomeRecord } from "../../contexts/learning";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { DurabilityLearningOpsStore } from "./durability-learning-ops";

let world: AdapterWorld;
const store = (env: Record<string, string> = {}) =>
  new DurabilityLearningOpsStore(world.durability, { HOME: world.env.home, ...env });

beforeEach(() => {
  world = adapterWorld();
});
afterEach(() => world.env.cleanup());

test("the newest report comes first, and other files are not reports", async () => {
  expect(await store().listRetroFiles()).toEqual([]);
  await store().saveRetroReport("2026-01.md", "january");
  await store().saveRetroReport("2026-02.md", "february");
  world.file("home/.shipwright/retros/notes.txt", "");
  expect(await store().listRetroFiles()).toEqual(["2026-02.md", "2026-01.md"]);
  expect(await store().readText(`${world.env.stateDir}/retros/2026-01.md`)).toBe("january");
  expect(await store().readText("/none")).toBeNull();
});

test("outcomes come from the old file, from the journal and from finished runs", async () => {
  expect(await store().readOutcomes()).toEqual([]);
  const outcome = (issue: string) => ({ issue }) as unknown as OutcomeRecord;
  world.file("home/.shipwright/optimization/outcomes.jsonl", '{"issue":"1"}\n\nbroken\n');
  await store().appendOutcome(outcome("2"));
  expect(await store().readOutcomes()).toEqual([outcome("1"), outcome("2")]);
  const line = (type: string, more: object) =>
    JSON.stringify({ type, issue: 3, ts: "2026-01-01T00:00:00Z", ...more });
  world.file(
    "home/.shipwright/events.jsonl",
    [line("pipeline.started", {}), line("pipeline.completed", { result: "success" })].join("\n"),
  );
  expect(await store().readEvents()).toHaveLength(2);
  expect(await store().readOutcomes()).toHaveLength(3);
});

test("what was learned is written where the settings say", async () => {
  const files = { templateWeightsJson: "w", iterationModelJson: "i", lastReportText: "r" };
  await store().saveOptimizationTexts(files);
  const dir = `${world.env.stateDir}/optimization`;
  expect(readFileSync(`${dir}/template-weights.json`, "utf8")).toBe("w");
  expect(readFileSync(`${dir}/last-report.txt`, "utf8")).toBe("r");
  await store({
    OPTIMIZATION_DIR: world.path("own"),
    ITERATION_MODEL_FILE: world.path("model.json"),
  }).saveOptimizationTexts(files);
  expect(readFileSync(world.path("own/template-weights.json"), "utf8")).toBe("w");
  expect(readFileSync(world.path("model.json"), "utf8")).toBe("i");
});
