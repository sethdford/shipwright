import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  CATEGORIZE,
  type Fixture,
  NO_TIMEOUT,
  REPO,
  run,
  STRATEGY,
  stepNamed,
  steps,
  withSandbox,
} from "./auto-retry-harness";

// ADR-0062: a run that the queue started asks for its own retry, by its run id. The steps are run for real.
const ENDED = stepNamed("Read how the run ended");
const PIPELINE = ".github/workflows/shipwright-pipeline.yml";
const LOG = { logFailed: "npm test\nsome output\n", jobs: NO_TIMEOUT };

function ended(api: Record<string, unknown> | string, runId = "100") {
  const fx = { ...LOG, api: typeof api === "string" ? api : JSON.stringify(api) };
  return withSandbox(fx, (env, sb) => run(env, sb, fx, ENDED, { RUN_ID: runId }));
}
const endedWith = (conclusion: string) =>
  ended({ status: "completed", conclusion, path: PIPELINE });

function strategy(conclusion: string, retryState: Fixture["retryState"]) {
  const fx = { ...LOG, retryState };
  return withSandbox(fx, (env, sb) =>
    run(env, sb, fx, STRATEGY, { ERROR_CATEGORY: "AUTH", CONCLUSION: conclusion }),
  );
}

describe("the run is read from GitHub, not from the request", () => {
  test("a failed or cancelled pipeline run goes on", () => {
    for (const conclusion of ["failure", "cancelled"]) {
      const { code, out } = endedWith(conclusion);
      expect(code).toBe(0);
      expect(out).toEqual({ run_id: "100", conclusion, failed: "true" });
    }
  });

  test("a run that did not fail is left alone, whoever asks", () => {
    expect(endedWith("success").out.failed).toBe("false");
    expect(endedWith("skipped").out.failed).toBe("false");
    expect(ended({ status: "completed", conclusion: null, path: PIPELINE }).out.failed).toBe(
      "false",
    );
  });

  test("another workflow's run, an unreadable answer and a bad id stop the job", () => {
    const other = { status: "completed", conclusion: "failure", path: ".github/workflows/ci.yml" };
    for (const result of [ended(other), ended("{"), ended({}), ended({}, "1; id"), ended({}, "")]) {
      expect(result.code).not.toBe(0);
      expect(result.out).toEqual({});
    }
  });

  test("no other step runs without that verdict", () => {
    const names = steps.map((s) => s.name);
    expect(names.indexOf("Read how the run ended")).toBeLessThan(
      names.indexOf("Extract issue number from failed run"),
    );
    expect(stepNamed("Extract issue number from failed run").if).toBe(
      "steps.ended.outputs.failed == 'true'",
    );
  });
});

describe("which failed runs get a retry", () => {
  test("a run that already got its retry gets no second one", () => {
    expect(strategy("failure", { retried: true }).out.skip_reason).toBe("repeated");
    // An answer without the field is no proof that there was none.
    expect(strategy("failure", { retried: undefined }).out.skip_reason).toBe("repeated");
  });

  test("a run that somebody stopped stays stopped; the watchdog's cancel is a failure", () => {
    expect(strategy("cancelled", {}).out).toMatchObject({
      should_retry: "false",
      skip_reason: "stopped",
    });
    // Past both rules, the next one (AUTH) decides.
    expect(strategy("cancelled", { watchdog_cancelled: true }).out.skip_reason).toBe("auth");
    expect(strategy("failure", {}).out.skip_reason).toBe("auth");
  });
});

describe("a spent budget waits for a person (ADR-0050)", () => {
  test.each([
    ["Run budget spent ($12.10 / $12.00) — stopping (LOOP BUDGET_EXHAUSTED)"],
    ["Daily budget exhausted ($25.86 / $25.00)"],
  ])("%s", (line) => {
    const fx = { ...LOG, logFailed: `pipeline\tRun Shipwright pipeline\t${line}\n` };
    withSandbox(fx, (env, sb) => {
      const { code, out } = run(env, sb, fx, CATEGORIZE, {});
      expect(code).toBe(0);
      expect(out.error_category).toBe("BUDGET");
      const next = run(env, sb, fx, STRATEGY, { ERROR_CATEGORY: "BUDGET" });
      expect(next.out).toMatchObject({ should_retry: "false", skip_reason: "budget" });
    });
  });
});

describe("the pipeline tells auto-retry about runs that GitHub sends no event for", () => {
  const workflow = parse(readFileSync(join(REPO, PIPELINE), "utf8"));
  const job = workflow.jobs["ask-for-retry"];

  test("it waits for every other job, and asks only for runs that the bot started", () => {
    const others = Object.keys(workflow.jobs).filter((name) => name !== "ask-for-retry");
    expect([...job.needs].sort()).toEqual(others.sort());
    expect(job.if).toContain("github.triggering_actor == 'github-actions[bot]' && (");
    expect(job.if).not.toContain("success");
  });

  test("it can start a workflow and nothing else, and names only its own run", () => {
    expect(job.permissions).toEqual({ actions: "write" });
    expect(job.steps).toHaveLength(1);
    expect(job.steps[0].run).toBe(
      'gh workflow run shipwright-auto-retry.yml --repo "$GITHUB_REPOSITORY" -f run_id="$GITHUB_RUN_ID"',
    );
  });
});
