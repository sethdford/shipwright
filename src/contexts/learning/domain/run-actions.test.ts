import { expect, test } from "bun:test";
import { pastRuns } from "../../../shared/kernel/past-runs";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { endedRun, manyRuns } from "../../../testing/past-runs";
import { actionsFrom, renderRunActions } from "./run-actions";
import { findRetroCauses, type RetroRunEvent } from "./run-retro";

const actionsOf = (events: readonly RunEvent[]) => {
  const past = pastRuns(events);
  return {
    past,
    actions: actionsFrom(findRetroCauses(events as readonly RetroRunEvent[], 0, true), past),
  };
};
const failed = (ago: number, reason: string | undefined, minutes: number, more = {}) =>
  endedRun(ago, false, { reason, ...more }, [["build", minutes, 1]]);

/** 40 runs, of which those named by `bad` failed; the key is how many runs ago. */
const history = (bad: Readonly<Record<number, RunEvent>>) =>
  manyRuns(40, (_, ago) => bad[ago] ?? endedRun(ago, true));

test("what will cost the most from here on comes first, not what is the most recent", () => {
  const { actions } = actionsOf(
    history({
      1: failed(1, "small", 3),
      2: failed(2, "big", 60),
      4: failed(4, "big", 60),
      6: failed(6, "small", 3),
    }),
  );
  expect(actions.map((a) => a.cause.reason)).toEqual(["big", "small"]);
  expect(actions[0]).toMatchObject({ runsSince: 1, lostSeconds: 7200, lostUsd: 2, gone: false });
  // 2 of the 39 runs up to then, an hour each, over the next 20; one good run since speaks for "gone".
  expect(actions[0]?.aheadSeconds).toBeCloseTo((0.95 / 1.95) * (2 / 40) * 20 * 3600);
});

test("a cause that stayed away for longer than luck allows is no action any more", () => {
  const often = Object.fromEntries(
    [30, 31, 32, 33, 34, 35].map((ago) => [ago, failed(ago, "gone", 30)]),
  );
  const { past, actions } = actionsOf(history({ ...often, 3: failed(3, "new", 5) }));
  expect(actions.map((a) => [a.cause.reason, a.gone])).toEqual([
    ["new", false],
    ["gone", true],
  ]);
  const text = renderRunActions(actions, past, 14);
  expect(text).toContain("33 of 40 runs shipped");
  expect(text).toContain("1. build: new");
  expect(text).toContain("Probably gone, so leave them:\n  - build: gone (6 run(s); 29 runs since");
});

test("the next step fits the cause", () => {
  const text = (event: RunEvent) => {
    const { past, actions } = actionsOf(history({ 1: event }));
    return renderRunActions(actions, past, 2);
  };
  expect(text(failed(1, "a fault", 5))).toContain("shipwright retro runs --hours 48 --file");
  expect(text(failed(1, undefined, 5, { gh_run_id: "42" }))).toContain("gh run view 42");
  expect(text(failed(1, undefined, 5))).toContain("shipwright logs");
  const cut = { type: "pipeline.stopped", outcome: undefined, failed_stage: "build" };
  expect(text(failed(1, "cancelled", 5, cut))).toContain("Find what it was doing");
});

test("a long list is cut, and nothing to do is said", () => {
  const seven = Object.fromEntries(
    [1, 2, 3, 4, 5, 6, 7].map((ago) => [ago, failed(ago, `fault ${"abcdefg"[ago]}x`, ago)]),
  );
  const { past, actions } = actionsOf(history(seven));
  expect(renderRunActions(actions, past, 14)).toContain("And 2 smaller ones");
  expect(renderRunActions([], past, 14)).toContain("Nothing stops runs now.");
  expect(renderRunActions([], [], 14)).toContain("No run ended in the last 14 days");
});
