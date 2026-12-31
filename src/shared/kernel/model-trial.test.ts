import { expect, test } from "bun:test";
import { armOf, type ModelTrial, parseTrial } from "./model-trial";

const trial: ModelTrial = { id: "build-sonnet", stage: "build", model: "sonnet", runs: 40 };

test("a trial file is read, and a bad one says what is wrong", () => {
  expect(parseTrial(JSON.stringify(trial))).toEqual({ ok: true, value: trial });
  const bad = (change: object) => {
    const r = parseTrial(JSON.stringify({ ...trial, ...change }));
    return r.ok ? "" : r.error;
  };
  expect(bad({ id: "A b" })).toContain("id must be");
  // What checks the work never changes for a trial.
  expect(bad({ stage: "review" })).toContain("stage must be one of plan, design, build, steward");
  expect(bad({ model: "gpt" })).toContain("model must be one of");
  for (const runs of [5, 20.5, "40"]) expect(bad({ runs })).toContain("runs must be");
  for (const text of ["{", "null", "3"]) expect(parseTrial(text).ok).toBe(false);
});

test("a run always lands on the same side, and the sides are about equal", () => {
  const ids = Array.from({ length: 1000 }, (_, i) => `pipeline-${i}`);
  const other = ids.filter((id) => armOf(trial, id) === "other").length;
  expect(other).toBeGreaterThan(430);
  expect(other).toBeLessThan(570);
  expect(armOf(trial, "x")).toBe(armOf(trial, "x"));
  // Another trial puts the runs on other sides, so a run's luck does not follow it.
  const same = ids.filter((id) => armOf(trial, id) === armOf({ ...trial, id: "plan-haiku" }, id));
  expect(same.length).toBeGreaterThan(400);
  expect(same.length).toBeLessThan(600);
});
