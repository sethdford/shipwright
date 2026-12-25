import { expect, it } from "vitest";
import type { DaemonEvent } from "../types/index";
import { computeFactoryEconomics } from "./metrics-transforms";
import { computeTimeline } from "./telemetry-views";

const START = Date.parse("2026-12-25T10:00:00Z");
/** Events of issue 1, one minute apart. */
const history = (...what: readonly Partial<DaemonEvent>[]): DaemonEvent[] =>
  what.map((e, i) => {
    const at = START + i * 60_000;
    return { type: "", ts: new Date(at).toISOString(), ts_epoch: at / 1000, issue: 1, ...e };
  });
const drawn = (events: DaemonEvent[]) =>
  (computeTimeline(events, null, 24, START / 1000 + 7200)[0]?.segments ?? []).map(
    (s) => `${s.stage} ${s.status} ${s.end ? (Date.parse(s.end) - Date.parse(s.start)) / 60_000 : "open"}`,
  );

it("draws each stage, the wait for a person, and the stage that goes on after it", () => {
  const waits = history(
    { type: "pipeline.started" },
    { type: "stage.started", stage: "build" },
    { type: "stage.completed", stage: "build" },
    { type: "stage.started", stage: "merge" },
    { type: "stage.gate_waiting", stage: "merge" },
    { type: "daemon.reap", result: "waiting" },
  );
  expect(drawn(waits)).toEqual(["build complete 1", "merge complete 1", "merge waiting open"]);
  const [again] = history({ type: "stage.started", stage: "merge", ts: "2026-12-25T10:10:00Z" });
  expect(drawn([...waits, again as DaemonEvent])).toEqual([
    "build complete 1", "merge complete 1", "merge waiting 6", "merge running open",
  ]);
});

it("ends a stage that was stopped in the middle, and shows a failed one", () => {
  expect(drawn(history({ type: "stage.started", stage: "build" }, { type: "daemon.reap", result: "failure" }))).toEqual(["build failed 1"]);
  expect(drawn(history({ type: "stage.started", stage: "test" }, { type: "stage.failed", stage: "test" }))).toEqual(["test failed 1"]);
});

it("counts a run that a person had to help as not autonomous, once", () => {
  const alone = history({ type: "pipeline.completed", result: "success" });
  const helped = history(
    { type: "stage.gate_waiting", issue: 2 }, { type: "pipeline.human_message", issue: 2 }, { type: "pipeline.completed", result: "success", issue: 2 },
  );
  expect(computeFactoryEconomics(alone).autonomy_rate_pct).toBe(100);
  expect(computeFactoryEconomics([...alone, ...helped]).autonomy_rate_pct).toBe(50);
});

it("claims no rate before a run has ended, and counts only what the runs cost", () => {
  const event = (type: string, more: object = {}) => ({ ts: "", type, ...more });
  const nothing = computeFactoryEconomics([event("daemon.spawn", { issue: 1 })]);
  expect(nothing).toMatchObject({ first_pass_yield_pct: null, rework_rate_pct: null, autonomy_rate_pct: null });
  const shipped = [1, 2].flatMap((issue) => [
    event("cost.record", { issue, cost_usd: 3 }),
    event("pipeline.completed", { issue, result: "success", cost_usd: 3 }),
  ]);
  expect(computeFactoryEconomics(shipped)).toMatchObject({ cost_per_pr: 3, total_cost_usd: 6, first_pass_yield_pct: 100 });
});
