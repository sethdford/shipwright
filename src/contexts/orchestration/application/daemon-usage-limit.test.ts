import { describe, expect, test } from "bun:test";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { type DaemonConfig, parseDaemonConfig } from "../domain/daemon-config";
import { renderDaemonStatus } from "../domain/daemon-render";
import { runDaemonStatus } from "./daemon-control";
import { reapAndHeartbeatActive } from "./daemon-reaper";
import { claimAndDispatchOne, createWorkerLoopState, pollAndEnqueueIssues } from "./daemon-worker";

const DAY_MS = 25 * 3600 * 1000;
const LIMIT_TEXT = "Claude AI usage limit: 5-hour limit reached – resets 3pm (UTC)";

function config(raw: Record<string, unknown> = {}): DaemonConfig {
  const res = parseDaemonConfig({ max_retries: 10, ...raw });
  if (!res.ok) throw new Error(`config rejected: ${String(res.error)}`);
  return res.value;
}

function setup(issues: number[]) {
  const made = createFakeDaemonPorts();
  made.controls.pid = 4242;
  made.controls.pidAlive = true;
  made.controls.openIssues = issues.map((n) => ({
    number: n,
    title: `Task ${n}`,
    body: "",
    labels: ["shipwright"],
  }));
  return { ...made, state: createWorkerLoopState(2) };
}

type Rig = ReturnType<typeof setup>;

async function dispatch(rig: Rig, cfg: DaemonConfig): Promise<boolean> {
  await pollAndEnqueueIssues(rig.ports, cfg, rig.state, { noGithub: false });
  return claimAndDispatchOne(rig.ports, cfg, rig.state, { noGithub: false, workerId: "w-1" });
}

async function failWith(rig: Rig, cfg: DaemonConfig, issue: number, logTail: string) {
  rig.controls.pollResults.set(issue, { state: "exited", exitCode: 1, logTail });
  await reapAndHeartbeatActive(rig.ports, cfg, rig.state, { noGithub: false });
}

async function statusText(rig: Rig): Promise<string> {
  const status = await runDaemonStatus(rig.ports);
  if (!status.ok) throw new Error("status failed");
  return `${JSON.stringify(status.value)}\n${renderDaemonStatus(status.value)}`;
}

describe("daemon usage-limit pause", () => {
  test("AC-1: usage_limit_max_resumes defaults to 20 and is configurable", () => {
    const d = parseDaemonConfig({});
    expect(d.ok && (d.value as unknown as Record<string, unknown>).usageLimitMaxResumes).toBe(20);
    const c = parseDaemonConfig({ usage_limit_max_resumes: 3 });
    expect(c.ok && (c.value as unknown as Record<string, unknown>).usageLimitMaxResumes).toBe(3);
  });

  test("AC-2: a Claude usage-limit failure pauses dispatch of every queued issue", async () => {
    const cfg = config();
    const rig = setup([1, 2]);
    expect(await dispatch(rig, cfg)).toBe(true);
    const first = [...rig.state.active.keys()][0] as number;
    await failWith(rig, cfg, first, LIMIT_TEXT);
    const before = rig.controls.spawned.length;
    expect(await dispatch(rig, cfg)).toBe(false);
    expect(await dispatch(rig, cfg)).toBe(false);
    expect(rig.controls.spawned.length).toBe(before);
  });

  test("AC-3: status shows paused_usage_limit, hit count, max resumes and error snippet", async () => {
    const cfg = config({ usage_limit_max_resumes: 7 });
    const rig = setup([1]);
    await dispatch(rig, cfg);
    await failWith(rig, cfg, 1, LIMIT_TEXT);
    const text = await statusText(rig);
    expect(text).toContain("paused_usage_limit");
    expect(text).toContain("5-hour limit reached");
    expect(text).toContain("7");
  });

  test("AC-4: dispatch resumes automatically after the reset time without a probe", async () => {
    const cfg = config();
    const rig = setup([1]);
    await dispatch(rig, cfg);
    await failWith(rig, cfg, 1, LIMIT_TEXT);
    expect(await dispatch(rig, cfg)).toBe(false);
    rig.controls.nowMs += DAY_MS;
    expect(await dispatch(rig, cfg)).toBe(true);
    expect(await statusText(rig)).not.toContain("paused_usage_limit");
  });

  test("AC-5: without a reset time the pause still ends after a backoff, not immediately", async () => {
    const cfg = config();
    const rig = setup([1]);
    await dispatch(rig, cfg);
    await failWith(rig, cfg, 1, "5-hour limit reached");
    expect(await dispatch(rig, cfg)).toBe(false);
    rig.controls.nowMs += DAY_MS;
    expect(await dispatch(rig, cfg)).toBe(true);
  });

  test("AC-6: exceeding usage_limit_max_resumes stops the daemon for good", async () => {
    const cfg = config({ usage_limit_max_resumes: 1 });
    const rig = setup([1]);
    await dispatch(rig, cfg);
    await failWith(rig, cfg, 1, LIMIT_TEXT);
    rig.controls.nowMs += DAY_MS;
    expect(await dispatch(rig, cfg)).toBe(true);
    await failWith(rig, cfg, 1, LIMIT_TEXT);
    expect(await statusText(rig)).toContain("stopped_usage_limit");
    rig.controls.nowMs += 10 * DAY_MS;
    expect(await dispatch(rig, cfg)).toBe(false);
    expect(await dispatch(rig, cfg)).toBe(false);
  });

  test("AC-7: other failures (429 rate limit, ordinary errors) do not pause the daemon", async () => {
    const ref = setup([1]);
    await dispatch(ref, config());
    await failWith(ref, config(), 1, LIMIT_TEXT);
    expect(await statusText(ref)).toContain("paused_usage_limit");
    for (const text of ["rate_limit_error: HTTP 429 too many requests", "tests failed: 3 errors"]) {
      const cfg = config();
      const rig = setup([1]);
      await dispatch(rig, cfg);
      await failWith(rig, cfg, 1, text);
      const out = await statusText(rig);
      expect(out).not.toContain("paused_usage_limit");
      expect(out).not.toContain("stopped_usage_limit");
    }
  });
});
