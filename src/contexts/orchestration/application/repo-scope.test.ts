import { expect, test } from "bun:test";
import { CANCEL_SIGNAL, issueRunId } from "../../../shared/kernel/run-signals";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import { DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { runDaemonStatus } from "./daemon-control";
import { appendDaemonEvent } from "./daemon-journal";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { retriageReadyIssues } from "./daemon-retriage";
import { loadUsageLimit } from "./daemon-usage-limit";
import { claimAndDispatchOne, createWorkerLoopState, pollAndEnqueueIssues } from "./daemon-worker";
import { homeScoped, repoScoped } from "./repo-scope";

/** Two repositories on one store, each with an issue #7. */
function twoRepos(scoped = repoScoped, clock = { ms: 1_000_000 }) {
  const store = createInMemoryDurability(() => clock.ms);
  const daemon = (repo: string) => {
    const { ports, controls } = createFakeDaemonPorts({ durability: scoped(store, repo) });
    const title = `Work on ${repo}`;
    controls.openIssues = [{ number: 7, title, body: "", labels: ["shipwright"] }];
    const state = createWorkerLoopState(1);
    const opts = { noGithub: false, workerId: repo };
    return {
      ...{ ports, controls, state },
      poll: () => pollAndEnqueueIssues(ports, DEFAULT_DAEMON_CONFIG, state, opts),
      start: () => claimAndDispatchOne(ports, DEFAULT_DAEMON_CONFIG, state, opts),
      reap: () => reapAndHeartbeatActive(ports, DEFAULT_DAEMON_CONFIG, state, opts),
    };
  };
  return { store, calc: daemon("acme/calc"), web: daemon("acme/web") };
}

const jobsOf = async ({ ports }: ReturnType<typeof twoRepos>["calc"]) => {
  const status = await runDaemonStatus(ports);
  return status.ok ? status.value.activeJobs.map((job) => job.title) : [];
};

test("issue #7 of two repositories are two pieces of work", async () => {
  const { calc, web } = twoRepos();
  await calc.poll();
  await web.poll();
  expect([await web.start(), await calc.start()]).toEqual([true, true]);
  expect(calc.controls.spawned.map((s) => s.title)).toEqual(["Work on acme/calc"]);
  expect(web.controls.spawned.map((s) => s.title)).toEqual(["Work on acme/web"]);
  expect(await jobsOf(calc)).toEqual(["Work on acme/calc"]);
});

test("an order to stop reaches the daemon of its repository only", async () => {
  const { store, calc, web } = twoRepos();
  for (const d of [calc, web]) {
    await d.poll();
    await d.start();
  }
  const runId = issueRunId(7, "acme/web");
  await store.signals.send({ runId, name: CANCEL_SIGNAL, payload: { reason: "too big" } });
  await calc.reap();
  await web.reap();
  expect(calc.state.stopping.size).toBe(0);
  expect(web.state.stopping.get(7)).toContain("too big");
});

test("the queue stays the repository's own when it is put in a new order", async () => {
  const { calc, web } = twoRepos();
  await calc.poll();
  const opts = { noGithub: false, workerId: "w", leaseMs: 1000, active: new Set<number>() };
  expect(await retriageReadyIssues(web.ports, DEFAULT_DAEMON_CONFIG, opts)).toEqual([]);
  expect(await retriageReadyIssues(calc.ports, DEFAULT_DAEMON_CONFIG, opts)).toEqual([7]);
  expect(await web.start()).toBe(false);
  expect(await calc.start()).toBe(true);
});

test("a usage limit of the Claude account holds back the daemons of all repositories", async () => {
  const { calc, web } = twoRepos();
  const data = { state: "paused_usage_limit", hit_count: 1 };
  await appendDaemonEvent(calc.ports, "daemon.usage_limit_paused", "2026-12-25T10:00:00Z", data);
  expect((await loadUsageLimit(web.ports, web.state)).state).toBe("paused_usage_limit");
});

const unnamed = (clock: { ms: number }) =>
  twoRepos(
    (store, repo) =>
      homeScoped(
        store,
        async () => repo,
        () => clock.ms,
      ),
    clock,
  );

test("a daemon without a name builds no issue that one of another repository left", async () => {
  const { calc, web } = unnamed({ ms: 1_000_000 });
  await calc.poll();
  // The daemon of calc ends here, and somebody starts one in the folder of web.
  expect(await web.start()).toBe(false);
  await web.poll();
  expect(await web.start()).toBe(true);
  expect(web.controls.spawned.map((s) => s.title)).toEqual(["Work on acme/web"]);
});

test("a person's go-ahead waits for the daemon of its repository", async () => {
  const clock = { ms: 1_000_000 };
  const { calc, web } = unnamed(clock);
  const payload = { issue: 7, title: "Work on acme/calc", resume: true };
  const item = { pool: "daemon:approved", runId: "issue-7", dedupeKey: "issue:7:resume", payload };
  await calc.ports.durability.queue.enqueue(item);
  const claimBy = (d: typeof calc) =>
    d.ports.durability.queue.claim("daemon:approved", "w", 60_000);
  expect(await claimBy(web)).toMatchObject({ ok: true, value: null });
  expect(await claimBy(calc)).toMatchObject({ ok: true, value: null });
  clock.ms += 10 * 60_000;
  expect(await claimBy(calc)).toMatchObject({ value: { payload: { issue: 7, resume: true } } });
});
