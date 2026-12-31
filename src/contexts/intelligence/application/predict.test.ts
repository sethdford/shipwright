import { expect, test } from "bun:test";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { runPredict } from "./predict";

const at = new Date().toISOString();
const history: readonly RunEvent[] = [
  ...[90, 100, 100, 110, 400].map((duration_s) => ({
    ...{ type: "stage.completed", stage: "build", ts: at, ts_epoch: 0, duration_s },
  })),
  ...["a", "b"].map((runId) => ({
    ...{ type: "learning.run-lesson", kind: "failure", ts: at, ts_epoch: 0, at, runId },
    ...{ signature: "s", stage: "test", symptom: "adds | expected 3" },
  })),
];

async function say(args: string[], baselines: string | null = null) {
  const lines: string[] = [];
  const ws = {
    ...{ home: "/h", cwd: "/r", env: {} },
    readText: async () => baselines,
    writeText: async () => {},
    appendText: async () => {},
    runEvents: async () => history,
  } as unknown as WorkspaceStore;
  await runPredict(args, ws, { out: (l) => lines.push(l), err: (l) => lines.push(l) });
  return lines.join("\n");
}

test("a stage is compared with what it usually took, unless a person keeps a baseline", async () => {
  expect(JSON.parse(await say(["anomaly", "build", "250"]))).toMatchObject({
    ...{ status: "warning", baseline: 100 },
  });
  expect(JSON.parse(await say(["anomaly", "plan", "250"]))).toMatchObject({
    ...{ status: "normal", baseline: 0 },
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
