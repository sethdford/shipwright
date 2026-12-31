import { expect, test } from "bun:test";
import { pastRuns } from "../../../shared/kernel/past-runs";
import { type RunEvent, toRunEvents } from "../../../shared/kernel/run-history";
import { endedRun, manyRuns } from "../../../testing/past-runs";
import { ofRepo, recurringSymptoms, usualStageSeconds } from "./run-patterns";

const NOW = Date.parse("2026-12-25T12:00:00Z");

test("every event of a run knows the repository that its start named", () => {
  const at = "2026-12-25T10:00:00Z";
  const rows = (run_id: string, repo?: string) => [
    { run_id, type: "pipeline.started", at, data: { issue: 1, ...(repo ? { repo } : {}) } },
    { run_id, type: "stage.completed", at, data: { stage: "build" } },
  ];
  const events = toRunEvents([...rows("a", "acme/calc"), ...rows("b", "acme/other"), ...rows("c")]);
  // An older run named no repository, so it counts for each.
  expect(ofRepo(events, "acme/calc").map((e) => e.run_id)).toEqual(["a", "a", "c", "c"]);
});

test("the usual time of a stage is the median of its last twenty", () => {
  const took = (seconds: number[]) =>
    pastRuns(
      manyRuns(seconds.length, (i, ago) =>
        endedRun(ago, true, {}, [["build", (seconds[i] ?? 0) / 60]]),
      ),
    );
  expect(usualStageSeconds(took([60, 60, 60, 60]), "build")).toBeNull();
  expect(usualStageSeconds(took([60, 900, 70, 80, 65]), "build")).toBe(70);
  const older = Array.from({ length: 30 }, () => 1);
  const newer = Array.from({ length: 20 }, () => 100);
  expect(usualStageSeconds(took([...older, ...newer]), "build")).toBe(100);
  expect(usualStageSeconds(took(newer), "plan")).toBeNull();
});

test("a failure of long ago, or one without its symptom, no longer counts", () => {
  const failure = (runId: string, at: string, symptom?: string): RunEvent => ({
    ...{ type: "learning.run-lesson", ts: at, ts_epoch: 0, kind: "failure", at },
    ...{ runId, signature: "s", stage: "test", ...(symptom ? { symptom } : {}) },
  });
  const old = failure("a", "2026-11-01T00:00:00Z", "x");
  const today = failure("b", "2026-12-25T00:00:00Z", "x");
  const bare = failure("c", "2026-12-25T00:00:00Z");
  expect(recurringSymptoms([old, today, bare], NOW)).toEqual([]);
  const again = failure("d", "2026-12-24T00:00:00Z", "x");
  expect(recurringSymptoms([today, again], NOW)).toEqual([
    {
      ...{ symptom: "x", stage: "test", issues: 2 },
      seenAt: ["2026-12-25", "2026-12-24"].map((day) => Date.parse(day) / 1000),
    },
  ]);
});
