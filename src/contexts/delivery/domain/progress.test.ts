import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  assessProgress,
  DEFAULT_PROGRESS_POLICY,
  evaluateWatchdogLiveness,
  type IterationSnapshot,
  movedTests,
  parseSnapshots,
} from "./progress";

const snap = (index: number, over: Partial<IterationSnapshot> = {}): IterationSnapshot => ({
  index,
  passingTests: null,
  failingTests: ["suite"],
  diffLines: 2,
  newCommits: 0,
  errorFingerprint: null,
  loopCompleteClaimed: false,
  ...over,
});

describe("assessProgress (W2-05, #8593)", () => {
  test("no test movement + repeated error -> stalled", () => {
    const history = [1, 2, 3, 4].map((i) => snap(i, { errorFingerprint: "execution:abc" }));
    expect(assessProgress(history, DEFAULT_PROGRESS_POLICY).kind).toBe("stalled");
  });

  test("#8547 fixture yields stalled", () => {
    const raw = JSON.parse(
      readFileSync(
        new URL("../../../testing/fixtures/wave2/stall-snapshots.json", import.meta.url),
        "utf8",
      ),
    );
    const parsed = parseSnapshots(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(assessProgress(parsed.snapshots, DEFAULT_PROGRESS_POLICY).kind).toBe("stalled");
    }
  });

  test("diff growth and commits alone do not count as progress", () => {
    const history = [1, 2, 3, 4].map((i) => snap(i, { diffLines: i * 40, newCommits: i }));
    expect(assessProgress(history, DEFAULT_PROGRESS_POLICY).kind).toBe("stalled");
  });

  test("a shrinking failing set is progress", () => {
    const history = [
      snap(1, { failingTests: ["a", "b"] }),
      snap(2, { failingTests: ["a", "b"] }),
      snap(3, { failingTests: ["a"] }),
    ];
    expect(assessProgress(history, DEFAULT_PROGRESS_POLICY).kind).toBe("progressing");
  });

  test("two quiet iterations are a plateau, not a stall", () => {
    const history = [
      snap(1, { failingTests: ["a"] }),
      snap(2, { failingTests: ["a"] }),
      snap(3, { failingTests: ["a"] }),
    ];
    expect(assessProgress(history, { stallIterations: 4, repeatFingerprint: 9 }).kind).toBe(
      "plateau",
    );
  });

  test("a completion claim with red tests is not converged", () => {
    const history = [snap(1, { failingTests: ["a"], loopCompleteClaimed: true })];
    expect(assessProgress(history, DEFAULT_PROGRESS_POLICY).kind).not.toBe("converged");
  });

  test("a completion claim with green tests is converged", () => {
    const history = [snap(1, { passingTests: 10, failingTests: [], loopCompleteClaimed: true })];
    expect(assessProgress(history, DEFAULT_PROGRESS_POLICY).kind).toBe("converged");
  });

  test("an empty history is progressing, not stalled", () => {
    expect(assessProgress([], DEFAULT_PROGRESS_POLICY).kind).toBe("progressing");
  });
});

describe("movedTests & parseSnapshots", () => {
  test("the first measured passing count counts as movement", () => {
    expect(movedTests(snap(1), snap(2, { passingTests: 5 }))).toBe(true);
  });

  test("an unchanged failing set and count is not movement", () => {
    expect(movedTests(snap(1, { passingTests: 5 }), snap(2, { passingTests: 5 }))).toBe(false);
  });

  test("parseSnapshots validates array shape and snapshot fields", () => {
    expect(parseSnapshots([snap(1)]).ok).toBe(true);
    expect(parseSnapshots([{ index: "1" }])).toEqual({
      ok: false,
      reason: "snapshot 0 is malformed",
    });
    expect(parseSnapshots({})).toEqual({ ok: false, reason: "history must be a JSON array" });
  });
});

describe("evaluateWatchdogLiveness (W2-06, #8570, #8594)", () => {
  test("fresh timer heartbeat with 90-min-old progress -> stuck (ignores HEARTBEAT/ALIVE)", () => {
    const nowMs = Date.parse("2026-12-20T12:00:00Z");
    const res = evaluateWatchdogLiveness({
      runId: "99001",
      runCreatedAt: "2026-12-20T10:00:00Z",
      nowEpochMs: nowMs,
      comments: [
        {
          body: "<!-- SHIPWRIGHT-PROGRESS: 99001 2026-12-20T10:30:00Z verdict=plateau -->\n<!-- SHIPWRIGHT-ALIVE: 2026-12-20T11:55:00Z -->",
          createdAt: "2026-12-20T11:55:00Z",
        },
        {
          body: "<!-- SHIPWRIGHT-HEARTBEAT: 2026-12-20T11:58:00Z:running -->",
          createdAt: "2026-12-20T11:58:00Z",
        },
      ],
    });
    expect(res.status).toBe("stuck");
    expect(res.silentMins).toBe(90);
    expect(res.lastProgressIso).toBe("2026-12-20T10:30:00Z");
  });

  test("ignores SHIPWRIGHT-PROGRESS markers from a different run id", () => {
    const nowMs = Date.parse("2026-12-20T12:00:00Z");
    const res = evaluateWatchdogLiveness({
      runId: "99002",
      runCreatedAt: "2026-12-20T10:30:00Z",
      nowEpochMs: nowMs,
      comments: [
        {
          body: "<!-- SHIPWRIGHT-PROGRESS: 99001 2026-12-20T11:55:00Z verdict=progressing -->",
          createdAt: "2026-12-20T11:55:00Z",
        },
      ],
    });
    expect(res.status).toBe("stuck");
    expect(res.silentMins).toBe(90);
  });

  test("recent run-scoped SHIPWRIGHT-PROGRESS movement -> healthy", () => {
    const nowMs = Date.parse("2026-12-20T12:00:00Z");
    const res = evaluateWatchdogLiveness({
      runId: "99003",
      runCreatedAt: "2026-12-20T10:00:00Z",
      nowEpochMs: nowMs,
      comments: [
        {
          body: "<!-- SHIPWRIGHT-PROGRESS: 99003 2026-12-20T11:50:00Z verdict=progressing -->",
          createdAt: "2026-12-20T11:50:00Z",
        },
      ],
    });
    expect(res.status).toBe("healthy");
    expect(res.silentMins).toBe(10);
  });
});
