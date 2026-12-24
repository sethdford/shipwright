import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { FakeProcessRunner } from "../../testing/fake-process-runner";
import { createTestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { appendStateEntry } from "../state/state-lease";
import { buildConnectPort } from "./fs-connect-port";

describe("what connect tells about this computer", () => {
  test("is what the daemon wrote into the run journal", async () => {
    const env = createTestEnv();
    const durability = SqliteDurability.open(join(env.stateDir, "durability.db"));
    try {
      let second = 0;
      const say = (stream: string, type: string, data: Record<string, unknown>) =>
        appendStateEntry(durability, stream, type, `2026-01-01T00:00:0${second++}Z`, data);
      await say("daemon:events", "daemon.spawn", { issue: 4, title: "Fix it" });
      await say("daemon:events", "daemon.spawn", { issue: 5, title: "Done soon" });
      await say("run-4", "pipeline.started", { issue: 4 });
      await say("run-4", "stage.started", { stage: "build" });
      await say("daemon:events", "daemon.reap", { issue: 5, result: "success" });
      await durability.queue.enqueue({
        pool: "daemon:issues",
        runId: "issue-6",
        dedupeKey: "issue:6",
        payload: { issue: 6 },
      });
      const port = buildConnectPort(
        { HOME: env.home },
        durability,
        new FakeProcessRunner([]),
        "/sw",
      );
      const work = await port.readWork();
      expect(work.activeJobs).toEqual([{ issue: 4, title: "Fix it", stage: "build" }]);
      expect(work.queued).toEqual([6]);
      expect(work.events.map((e) => e.type)).toContain("daemon.reap");
    } finally {
      durability.close();
      env.cleanup();
    }
  });
});
