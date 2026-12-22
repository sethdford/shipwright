import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runHeartbeat } from "./heartbeat";

const NOW = Date.parse("2026-12-22T10:01:00Z");
const beat = (text: string) =>
  fakeWorkspace({ files: { "/home/.shipwright/heartbeats/job.json": text } });
const MINUTE_OLD = JSON.stringify({ updated_at: "2026-12-22T10:00:00Z" });

async function check(text: string, ...options: string[]) {
  const { ws, io, output, errors } = beat(text);
  const code = await runHeartbeat(["check", "job", ...options], ws, io, NOW);
  return { code, text: output() + errors() };
}

describe("heartbeat check", () => {
  test("knows alive from stale, also with a limit of 0", async () => {
    expect(await check(MINUTE_OLD)).toEqual({ code: 0, text: "✓ Job job alive (60s ago)" });
    expect((await check(MINUTE_OLD, "--timeout", "59")).code).toBe(1);
    expect((await check(MINUTE_OLD, "--timeout", "0")).text).toContain("timeout: 0s");
  });

  test("refuses a limit that is no number and a file that says nothing", async () => {
    expect((await check(MINUTE_OLD, "--timeout", "soon")).text).toContain("needs a number");
    for (const text of ["{oops", "{}", '{"updated_at":"whenever"}']) {
      expect(await check(text)).toEqual({
        code: 1,
        text: "Invalid heartbeat file for job: job",
      });
    }
  });
});
