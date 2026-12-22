import { expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import type { PipelineState } from "../domain/pipeline-types";
import { runMonitorStage } from "./pipeline-stage-canary";
import type { StageContext } from "./pipeline-stage-intake";
import { runValidateStage } from "./pipeline-stage-postmerge";

const URL_OK = "https://app.example.com/health";
const REPORT = "/repo/.claude/pipeline-artifacts/monitor-report.json";
const TELEMETRY = "/repo/.claude/pipeline-artifacts/canary-telemetry.json";

const RECEIPT = "/repo/.claude/pipeline-artifacts/deploy-receipt.json";

interface World {
  readonly config: Record<string, unknown>;
  /** One answer per health check; the last one repeats. */
  readonly statuses?: readonly (number | null)[];
  /** What the log command prints at each check, or null when it fails; the last one repeats. */
  readonly logs?: readonly (string | null)[];
  readonly telemetry?: string;
  readonly noHttp?: boolean;
  /** What the rollback command does; without it none is configured. */
  readonly rollback?: "works" | "fails";
  readonly deployStatus?: string;
}

function world(w: World) {
  const files = new Map<string, string>(w.telemetry ? [[TELEMETRY, w.telemetry]] : []);
  files.set(RECEIPT, JSON.stringify({ recordedAt: "first deploy" }));
  const waits: number[] = [];
  const ran: string[] = [];
  const journal: { type: string; data: Record<string, unknown> }[] = [];
  let asked = 0;
  let read = 0;
  const pick = <T>(list: readonly T[], i: number): T => list[Math.min(i, list.length - 1)] as T;
  const state = {
    issueNumber: "42",
    lastTestCommand: "bun test",
    stageStatuses: { deploy: w.deployStatus ?? "complete" },
    stages: ["deploy", "validate", "monitor"].map((id) => ({
      id,
      enabled: true,
      gate: "auto",
      config: id === "deploy" ? {} : w.config,
    })),
  } as unknown as PipelineState;
  const ctx = {
    repoRoot: "/repo",
    opts: {},
    fence: { workId: "w-1", epoch: 1 },
    emit: () => {},
    ports: {
      now: () => 1_760_000_000_000,
      sleep: async (ms: number) => void waits.push(ms / 1000),
      ...(w.noHttp ? {} : { httpStatus: async () => pick(w.statuses ?? [200], asked++) }),
      ...(w.rollback
        ? {
            rollback: async () => {
              ran.push("rollback");
              return w.rollback === "works"
                ? ok(undefined)
                : err({ kind: "failed", message: "no" });
            },
          }
        : {}),
      git: { detectTestCmd: async () => "" },
      commands: {
        run: async (cmd: string) => {
          ran.push(cmd);
          const output = pick(w.logs ?? [""], read++);
          return ok({ passed: output !== null, timedOut: false, tail: "", output: output ?? "" });
        },
      },
      artifacts: {
        exists: async (p: string) => files.has(p),
        read: async (p: string) => {
          const text = files.get(p);
          return text === undefined ? err({ kind: "not_found", message: p }) : ok(text);
        },
        write: async (p: string, text: string) => {
          files.set(p, text);
          return ok(undefined);
        },
      },
      durability: {
        journal: {
          append: async (_f: unknown, e: { type: string; data: Record<string, unknown> }) => {
            journal.push(e);
            return ok(e);
          },
        },
      },
    },
  } as unknown as StageContext;
  const report = () => JSON.parse(files.get(REPORT) ?? "{}") as Record<string, unknown>;
  return { state, ctx, files, waits, ran, journal, report };
}

async function monitor(w: World) {
  const at = world(w);
  const res = await runMonitorStage(at.state, at.ctx);
  return { ...at, why: res.ok ? null : res.error.message };
}

async function validate(w: World) {
  const at = world(w);
  const res = await runValidateStage(at.state, at.ctx);
  return { ...at, why: res.ok ? null : res.error.message };
}

test("monitor watches a healthy deploy every 30 s for the time that the template sets", async () => {
  const r = await monitor({ config: { health_url: URL_OK, duration_minutes: 2 } });
  expect(r.why).toBeNull();
  expect(r.waits).toEqual([30, 30, 30]);
  expect(r.report()).toMatchObject({ action: "healthy", checks: 4, healthFailures: 0 });
  expect(r.journal.map((j) => j.type)).toEqual(["pipeline.monitor"]);
});

test("monitor stops at once when the errors reach the limit", async () => {
  for (const statuses of [[500], [null], [404]]) {
    const r = await monitor({ config: { health_url: URL_OK, error_threshold: 2 }, statuses });
    expect(r.why).toContain("2 failed health check(s)");
    expect(r.waits).toEqual([30]);
    expect(r.report()).toMatchObject({ action: "broken", checks: 2 });
  }
});

test("a service that is down at the end fails, one that came back does not", async () => {
  const config = { health_url: URL_OK, duration_minutes: 1 };
  expect((await monitor({ config, statuses: [200, 503] })).why).toContain(
    "last health check failed",
  );
  expect((await monitor({ config, statuses: [503, 200] })).why).toBeNull();
});

test("monitor counts each new log line once, and a log command that fails as an error", async () => {
  const config = { log_cmd: "logs", duration_minutes: 2, error_threshold: 3 };
  // What the log holds at the first check can be from before the deploy.
  const old = await monitor({ config, logs: ["ERROR a\nERROR b\nERROR c"] });
  expect([old.why, old.report().logErrors]).toEqual([null, 0]);
  const same = await monitor({ config, logs: ["ok", "ok\nERROR a"] });
  expect(same.why).toBeNull();
  expect(same.ran).toEqual(["logs", "logs", "logs", "logs"]);
  expect(same.report()).toMatchObject({ logErrors: 1 });
  const grows = ["", "ERROR a", "ERROR a\nFATAL b", "ERROR a\nFATAL b\nPANIC c"];
  expect((await monitor({ config, logs: grows })).why).toContain("3 log error(s)");
  expect((await monitor({ config, logs: [null] })).why).toContain("3 failed log_cmd");
  const custom = { ...config, log_pattern: "^oops", error_threshold: 1 };
  expect((await monitor({ config: custom, logs: ["", "ERROR a"] })).why).toBeNull();
  expect((await monitor({ config: custom, logs: ["", "oops"] })).why).toContain("1 log error(s)");
});

test("monitor refuses settings that it cannot use", async () => {
  const bad = async (config: Record<string, unknown>, more: Partial<World> = {}) =>
    (await monitor({ config, ...more })).why;
  expect(await bad({ health_url: "file:///etc/passwd" })).toContain("not an http(s) address");
  expect(await bad({ log_cmd: "logs", log_pattern: "(" })).toContain("not a valid pattern");
  expect(await bad({ health_url: URL_OK }, { noHttp: true })).toContain("cannot ask");
  expect(await bad({ health_url: "__HEALTH_URL__" })).toContain("not measured");
});

test("canary telemetry still decides after a healthy watch", async () => {
  const sample = (errorRatePct: number, sampleCount: number) =>
    JSON.stringify({ stage: 10, errorRatePct, p99LatencyMs: 80, sampleCount });
  const config = { health_url: URL_OK, duration_minutes: 1 };
  expect((await monitor({ config, telemetry: sample(20, 500) })).why).toContain("SLO breach");
  // Too few samples give no verdict, but the watch did measure the deploy.
  expect((await monitor({ config, telemetry: sample(0, 1) })).why).toBeNull();
});

test("validate runs smoke_cmd in place of the tests, then waits for health_url", async () => {
  const config = { smoke_cmd: "./smoke", health_url: URL_OK };
  const r = await validate({ config, statuses: [null, 503, 200] });
  expect([r.why, r.ran, r.waits]).toEqual([null, ["./smoke"], [5, 10]]);
  expect((await validate({ config: {} })).ran).toEqual(["bun test"]);
  const down = await validate({ config, statuses: [503] });
  expect(down.why).toContain("not healthy after 5 tries");
  expect(down.waits).toEqual([5, 10, 20, 40]);
  const smokeFailed = await validate({ config, logs: [null] });
  expect([smokeFailed.why?.includes("validate stage failed"), smokeFailed.waits]).toEqual([
    true,
    [],
  ]);
  expect((await validate({ config: { health_url: "ftp://x" } })).why).toContain("not an http(s)");
});

const BROKEN = { health_url: URL_OK, error_threshold: 1, auto_rollback: true };

test("a broken deploy is rolled back when the template says so, and only then", async () => {
  const done = await monitor({ config: BROKEN, statuses: [500], rollback: "works" });
  expect(done.why).toEndWith("The deploy was rolled back");
  expect(done.ran).toEqual(["rollback"]);
  expect(done.journal.map((j) => [j.type, j.data.status])).toEqual([
    ["pipeline.monitor", undefined],
    ["pipeline.rollback", "started"],
    ["pipeline.rollback", "done"],
  ]);
  const off = { ...BROKEN, auto_rollback: false };
  for (const w of [
    { config: off, statuses: [500] },
    { config: BROKEN, statuses: [200] },
    { config: BROKEN, statuses: [500], deployStatus: "skipped" },
    { config: { ...BROKEN, health_url: "ftp://x" } },
  ]) {
    expect((await monitor({ ...w, rollback: "works" })).ran).toEqual([]);
  }
});

test("a log command that fails is no reason to roll back", async () => {
  const config = { log_cmd: "logs", error_threshold: 2, auto_rollback: true };
  const unread = await monitor({ config, logs: [null], rollback: "works" });
  expect(unread.why).toContain("2 failed log_cmd");
  expect(unread.ran).not.toContain("rollback");
  const seen = await monitor({ config, logs: ["", "ERROR a\nERROR b"], rollback: "works" });
  expect(seen.ran).toContain("rollback");
});

test("canary telemetry over its limits is a reason to roll back", async () => {
  const telemetry = JSON.stringify({
    stage: 10,
    errorRatePct: 20,
    p99LatencyMs: 80,
    sampleCount: 500,
  });
  const r = await monitor({ config: { auto_rollback: true }, telemetry, rollback: "works" });
  expect(r.why).toEndWith("The deploy was rolled back");
});

test("the run says so when it cannot roll back", async () => {
  const none = await monitor({ config: BROKEN, statuses: [500] });
  expect(none.why).toContain("still live");
  expect(none.why).toContain("SHIPWRIGHT_ROLLBACK_CMD is not set");
  const fails = await monitor({ config: BROKEN, statuses: [500], rollback: "fails" });
  expect(fails.why).toContain("The rollback failed, so the broken version may still be live: no");
});

test("a resumed run does not take the old version for a healthy deploy", async () => {
  const at = world({ config: BROKEN, statuses: [500, 200], rollback: "works" });
  expect((await runMonitorStage(at.state, at.ctx)).ok).toBe(false);
  const again = await runMonitorStage(at.state, at.ctx);
  expect(again.ok ? "" : again.error.message).toContain("Deploy again to go on");
  expect(at.ran).toEqual(["rollback"]);
  at.files.set(RECEIPT, JSON.stringify({ recordedAt: "second deploy" }));
  expect((await runMonitorStage(at.state, at.ctx)).ok).toBe(true);
});
