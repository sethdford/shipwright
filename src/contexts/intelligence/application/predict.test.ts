import { expect, test } from "bun:test";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { endedRun, manyRuns } from "../../../testing/past-runs";
import { runPredict } from "./predict";

const at = new Date().toISOString();
const history: readonly RunEvent[] = [
  ...[90, 100, 100, 110, 400].map((s, i) => endedRun(9 - i, true, {}, [["build", s / 60]])),
  ...["a", "b"].map((runId) => ({
    ...{ type: "learning.run-lesson", kind: "failure", ts: at, ts_epoch: 0, at, runId },
    ...{ signature: "s", stage: "test", symptom: "adds | expected 3" },
  })),
];

async function say(args: string[], baselines: string | null = null, events = history) {
  const lines: string[] = [];
  const ws = {
    ...{ home: "/h", cwd: "/r", env: {} },
    readText: async () => baselines,
    writeText: async () => {},
    appendText: async () => {},
    runEvents: async () => events,
  } as unknown as WorkspaceStore;
  await runPredict(args, ws, { out: (l) => lines.push(l), err: (l) => lines.push(l) });
  return lines.join("\n");
}

test("a stage is compared with what it usually took, unless a person keeps a baseline", async () => {
  expect(JSON.parse(await say(["anomaly", "build", "250"]))).toMatchObject({
    ...{ status: "warning", baseline: 100 },
  });
  expect(JSON.parse(await say(["anomaly", "plan", "250"]))).toMatchObject({
    ...{ status: "unknown", baseline: null },
  });
  expect(JSON.parse(await say(["anomaly", "build", "250"], '{"build":50}'))).toMatchObject({
    ...{ status: "critical", baseline: 50 },
  });
});

test("prevent lists the failures that several issues met in that stage", async () => {
  expect(await say(["prevent", "test"])).toContain("2 issues: adds | expected 3");
  expect(await say(["prevent", "build"])).toBe(
    "No failure of build came back in the last 30 days.",
  );
});

test.each(["-5", "abc", "0", "", "5abc", "Infinity"])(
  'a usual time of "%s" is refused before anything is read or recorded',
  async (usual) => {
    const lines: string[] = [];
    const untouchable = {} as WorkspaceStore;
    const io = { out: () => {}, err: (l: string) => lines.push(l) };
    expect(await runPredict(["anomaly", "build", "10", usual], untouchable, io)).toBe(1);
    expect(lines).toEqual([`The usual time must be a number of seconds above 0, not "${usual}"`]);
  },
);

test("a typed usual time wins over a stored baseline, and exactly twice it is normal", async () => {
  expect(JSON.parse(await say(["anomaly", "build", "10", "5"], '{"build":50}'))).toEqual({
    ...{ status: "normal", ratio: 2, value: 10, baseline: 5 },
  });
});

test("a negative baseline is refused before anything is read or written", async () => {
  const lines: string[] = [];
  const untouchable = {} as WorkspaceStore;
  const io = { out: () => {}, err: (l: string) => lines.push(l) };
  expect(await runPredict(["baseline", "speed", "-4"], untouchable, io)).toBe(1);
  expect(lines).toEqual(['A baseline must be a number of seconds of 0 or more, not "-4"']);
});

test.each(["0", "12.5"])("a baseline of %s seconds is kept", async (seconds) => {
  expect(JSON.parse(await say(["baseline", "speed", seconds]))).toEqual({
    ...{ metric: "speed", baseline: Number(seconds) },
  });
});

test("risk gives odds from earlier runs, and none before ten have ended", async () => {
  const few = JSON.parse(await say(["risk", "Fix a typo"]));
  expect(few).toMatchObject({ level: "unknown", risk_score: null });
  // Small issues ship, big ones do not.
  const runs = manyRuns(20, (i, ago) =>
    endedRun(ago, i % 2 === 0, { size: i % 2 === 0 ? "fast" : "full" }, [["build", 10, 2]]),
  );
  const small = JSON.parse(await say(["risk", "Fix a typo", "--size", "fast"], null, runs));
  const big = JSON.parse(await say(["risk", "--size", "full", "Fix a typo", "--json"], null, runs));
  expect(small).toMatchObject({ level: "low", usual_seconds: 600, usual_cost_usd: 2 });
  expect(big.level).toBe("critical");
  expect(small.chance_to_ship).toBeGreaterThan(80);
  expect(await say(["risk", "Fix a typo", "--size", "huge"])).toContain("--size takes fast");
});
