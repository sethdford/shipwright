import { expect, test } from "bun:test";
import type { DiffVerifyPort } from "../diff-verify-ports";
import type { DiffVerifyReport } from "../domain/diff-verify";
import { runDiffVerify } from "./diff-verify";

/** Each run of the changed code takes the next of `times`; the base always takes 60 ms. */
async function verify(times: number[]) {
  const reports: DiffVerifyReport[] = [];
  const took = (durationMs: number) => ({
    ...{ exitCode: 0, stdout: "same", stderr: "", durationMs, timedOut: false },
  });
  const port: DiffVerifyPort = {
    nowIso: () => "2026-12-25T00:00:00Z",
    runInBaseWorktree: async () => took(60),
    runInCurrentTree: async () => took(times.shift() ?? 0),
    recordReport: async (report) => void reports.push(report),
  };
  const code = await runDiffVerify(["--", "probe"], port, { out: () => {}, err: () => {} });
  return { code, verdicts: reports.map((r) => r.verdict), left: times.length };
}

test("one slow measurement on a busy machine is measured again", async () => {
  expect(await verify([900, 70, 1])).toEqual({ code: 0, verdicts: ["equivalent"], left: 1 });
});

test("a slowdown that comes back is a regression", async () => {
  expect(await verify([900, 900, 900])).toEqual({ code: 1, verdicts: ["regression"], left: 0 });
});
