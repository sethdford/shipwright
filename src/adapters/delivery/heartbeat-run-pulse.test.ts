import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { FsWorkspaceStore } from "../state/fs-workspace-store";
import { allRunPulses, HeartbeatRunPulse } from "./heartbeat-run-pulse";

test("the heartbeat of a run is there while it works, and goes when it ends or is stopped", async () => {
  const env = createTestEnv();
  try {
    const ws = new FsWorkspaceStore(new BunProcessRunner(), { HOME: env.home }, env.home);
    const file = join(env.home, ".shipwright", "heartbeats", "run-7.json");
    const pulse = new HeartbeatRunPulse(ws, () => new Date("2026-12-25T10:00:00Z"), 41);
    const run = { runId: "run-7", issue: "#7", stage: "build" };

    await pulse.beat(run);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      ...{ pid: 41, issue: 7, stage: "build", last_activity: "Working on build" },
      updated_at: "2026-12-25T10:00:00.000Z",
    });
    await pulse.end("run-7");
    expect(existsSync(file)).toBe(false);

    await pulse.beat(run);
    allRunPulses.killAll();
    expect(existsSync(file)).toBe(false);
    await pulse.end("run-7");
  } finally {
    env.cleanup();
  }
});
