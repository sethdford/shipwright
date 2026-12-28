import { expect, test } from "bun:test";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { runPredict } from "./predict";

async function anomaly(seconds: string, usual: string) {
  const out: string[] = [];
  const err: string[] = [];
  const ws = {
    ...{ home: "/h", cwd: "/r", env: {} },
    readText: async () => null,
    writeText: async () => {},
    appendText: async () => {},
    runEvents: async () => [],
  } as unknown as WorkspaceStore;
  const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
  const code = await runPredict(["anomaly", "build", seconds, usual], ws, io);
  return { code, out: out.join("\n"), all: [...out, ...err].join("\n") };
}

test("AC-1: a usual time that is not a number above 0 is refused and named", async () => {
  for (const usual of ["-5", "abc", "0", "-0.5", "5abc"]) {
    const res = await anomaly("10", usual);
    expect({ usual, refused: res.code !== 0 }).toEqual({ usual, refused: true });
    expect(res.all).toContain(usual);
    expect(res.out).not.toContain('"status"');
  }
});

test("AC-2: a usual time above 0 works as before, unlike a negative one", async () => {
  for (const [seconds, usual, status, ratio] of [
    ["10", "5", "warning", 2],
    ["16", "5", "critical", 3.2],
    ["1", "0.5", "warning", 2],
  ] as const) {
    const res = await anomaly(seconds, usual);
    expect(res.code).toBe(0);
    const verdict = JSON.parse(res.out);
    expect(verdict).toMatchObject({ value: Number(seconds), baseline: Number(usual), ratio });
    if (seconds === "16") expect(verdict.status).toBe(status);
  }
  expect((await anomaly("10", "-5")).code).not.toBe(0);
});
