import { describe, expect, test } from "bun:test";
import { CANCEL_SIGNAL, issueRunId, stoppedByPerson } from "../../../shared/kernel/run-signals";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { DAEMON_ISSUE_POOL } from "./daemon-journal";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { claimAndDispatchOne, createWorkerLoopState, pollAndEnqueueIssues } from "./daemon-worker";

const OPTS = { noGithub: false };

async function running() {
  const { ports, controls } = createFakeDaemonPorts();
  controls.openIssues = [{ number: 7, title: "Ship feature", body: "", labels: ["shipwright"] }];
  const state = createWorkerLoopState(2);
  const order = () =>
    ports.durability.signals.send({
      ...{ runId: issueRunId(7), name: CANCEL_SIGNAL, payload: { reason: "too big" } },
    });
  const start = async () => {
    await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, OPTS);
    await claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, { ...OPTS, workerId: "w-1" });
  };
  const reap = () => reapAndHeartbeatActive(ports, DEFAULT_DAEMON_CONFIG, state, OPTS);
  const ended = async () => {
    const journal = await ports.durability.journal.read(issueRunId(7));
    const labels = controls.githubWriter.writes.at(-2)?.detail;
    const comment = controls.githubWriter.writes.at(-1)?.detail;
    const result = journal.ok ? journal.value.at(-1)?.data.result : null;
    const next = await ports.durability.queue.claim(DAEMON_ISSUE_POOL, "w-2", 1000);
    return { result, labels, comment, queued: next.ok && next.value !== null };
  };
  return { controls, state, order, start, reap, ended };
}

const STOPPED = {
  result: "rejected",
  labels: { remove: ["in-progress", "shipwright"], add: [] },
  comment: expect.stringContaining("A person stopped the pipeline of issue #7: too big"),
  queued: false,
};

describe("a person's order to stop", () => {
  const failed = { state: "exited", exitCode: 1, logTail: "" } as const;

  test("ends a working job, which is not started again", async () => {
    const { controls, state, order, start, reap, ended } = await running();
    await start();
    await order();
    await reap();
    expect(state.stopping.get(7)).toContain("too big");
    controls.pollResults.set(7, failed);
    await reap();
    expect(await ended()).toEqual(STOPPED);
    expect(state.consecutiveFailures.count).toBe(0);
  });

  test("counts also when the process was ended before the daemon read the order", async () => {
    const { controls, order, start, reap, ended } = await running();
    await start();
    await order();
    controls.pollResults.set(7, failed);
    await reap();
    expect(await ended()).toEqual(STOPPED);
  });

  test("is known from the run's own log", async () => {
    const { controls, start, reap, ended } = await running();
    await start();
    const logTail = `▸ Resuming\n${stoppedByPerson.line("too big", "  ")}\nRun outcome: failed`;
    controls.pollResults.set(7, { ...failed, logTail });
    await reap();
    expect(await ended()).toEqual(STOPPED);
  });

  test("for an earlier job does not stop the next one", async () => {
    const { state, order, start, reap } = await running();
    await order();
    await start();
    await reap();
    expect(state.stopping.size).toBe(0);
  });
});
