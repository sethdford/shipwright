import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { ProcessDaemonWorker } from "./process-daemon-worker";

const SPEC = {
  issue: 7,
  title: "Add a widget",
  template: "autonomous",
  baseBranch: "main",
  model: "",
  effortLevel: "",
  fallbackModel: "",
  skipGates: false,
};
/** Stands in for `sw`: writes to both streams in turn and fails. */
const SW = `#!/bin/sh
for i in 1 2 3; do echo "out $i $ATTEMPT_TEXT"; echo "err $i" >&2; done
exit 3
`;

test("a job's log has both streams in order and keeps earlier attempts", async () => {
  const env = createTestEnv();
  try {
    writeFileSync(join(env.root, "sw"), SW);
    chmodSync(join(env.root, "sw"), 0o755);
    // The worktree is already there, as it is for a retry, so git is not needed.
    mkdirSync(join(env.stateDir, "worktrees", "daemon-issue-7"), { recursive: true });
    const runner = { run: () => Promise.reject(new Error("no command expected")) };
    const attempt = async (retryAttempt: number) => {
      const childEnv = { ATTEMPT_TEXT: retryAttempt === 0 ? "first" : "second" };
      const worker = new ProcessDaemonWorker(runner, env.root, env.root, env.stateDir, childEnv);
      const job = await worker.spawnPipeline({ ...SPEC, retryAttempt });
      if (!job.ok) throw new Error(job.error.message);
      for (;;) {
        const poll = await worker.pollJob(job.value);
        if (poll.state === "exited") return poll;
        await Bun.sleep(10);
      }
    };
    await attempt(0);
    const second = await attempt(1);
    expect(second.exitCode).toBe(3);
    expect(second.logTail.trim().split("\n")).toEqual(
      [1, 2, 3].flatMap((i) => [`out ${i} second`, `err ${i}`]),
    );
    const log = readFileSync(join(env.stateDir, "logs", "issue-7.log"), "utf8");
    expect(log).toContain("attempt 1, ");
    expect(log).toContain("out 3 first");
    expect(log).toContain("attempt 2, ");
  } finally {
    env.cleanup();
  }
});
