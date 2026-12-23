import { expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { fakeSafetyPorts } from "../../../testing/fake-safety-ports";
import { DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { renderDaemonStatus } from "../domain/daemon-render";
import type { PullSummary } from "../domain/flow";
import { runDaemonStatus } from "./daemon-control";
import { appendDaemonEvent, DAEMON_EVENTS_STREAM } from "./daemon-journal";
import { claimAndDispatchOne, createWorkerLoopState, pollAndEnqueueIssues } from "./daemon-worker";

const waitingPull = (number: number): PullSummary => ({
  ...{ number, author: "someone", labels: ["shipwright"] },
  ...{ draft: false, approved: false },
});

/** A running daemon with one issue to start, while `pulls` wait for a person. */
async function daemonWith(count: number) {
  const world = { pulls: Array.from({ length: count }, (_, i) => waitingPull(i + 1)), down: false };
  const open = async () =>
    world.down ? err({ kind: "transient" as const, message: "HTTP 502" }) : ok(world.pulls);
  const { ports, controls } = createFakeDaemonPorts({
    safety: fakeSafetyPorts({ pulls: { open } }),
  });
  controls.pid = 1234;
  controls.pidAlive = true;
  controls.openIssues = [{ number: 50, title: "Next", body: "", labels: ["shipwright"] }];
  const state = createWorkerLoopState(2);
  const said: string[] = [];
  const opts = { noGithub: false, workerId: "w-1", onLog: (line: string) => said.push(line) };
  await pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, opts);
  const look = () => claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, opts);
  const status = async () => {
    const view = await runDaemonStatus(ports);
    if (!view.ok) throw new Error(view.error.message);
    return renderDaemonStatus(view.value);
  };
  const events = async () => {
    const all = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
    return all.ok ? all.value.map((e) => e.type) : [];
  };
  return { world, ports, controls, said, look, status, events };
}

const WHY =
  "Not taking new issues (review_wip): 5 agent PRs awaiting review (#1, #2, #3, #4, #5) + 0 runs in flight (limit 5). To go on, merge or close pull requests that wait for a person";

test("a daemon that waits for a person says so once, and says when it goes on", async () => {
  const { world, said, look, status, events } = await daemonWith(5);
  for (let i = 0; i < 4; i++) expect(await look()).toBe(false);
  expect(said).toEqual([WHY]);
  expect(await status()).toContain(`⚠ ${WHY}`);

  world.pulls = world.pulls.slice(1);
  expect(await look()).toBe(true);
  expect(said).toEqual([WHY, "Taking new issues again"]);
  expect(await status()).not.toContain("Not taking new issues");
  expect(await events()).toEqual(["daemon.held", "daemon.freed", "daemon.spawn"]);
});

test("one failed look at GitHub is not reported", async () => {
  const { world, said, look, events } = await daemonWith(0);
  world.down = true;
  expect(await look()).toBe(false);
  world.down = false;
  expect(await look()).toBe(true);
  expect(said).toEqual([]);
  expect(await events()).toEqual(["daemon.spawn"]);
});

test("status does not repeat what an earlier or a stopped daemon said", async () => {
  const { ports, controls, look, status } = await daemonWith(5);
  await look();
  await look();
  controls.pidAlive = false;
  expect(await status()).not.toContain("Not taking new issues");
  controls.pidAlive = true;
  await appendDaemonEvent(ports.durability, "daemon.started", "2026-10-14T11:00:00Z", {});
  expect(await status()).not.toContain("Not taking new issues");
});
