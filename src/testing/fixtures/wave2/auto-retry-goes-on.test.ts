import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CATEGORIZE,
  type Fixture,
  NO_TIMEOUT,
  REPO,
  run,
  STRATEGY,
  stepNamed,
  withSandbox,
} from "./auto-retry-harness";

// ADR-0089: a retry goes on where the run stopped, and names the real cause. The steps are run for real.
const LOG = { logFailed: "npm test\nsome output\n", jobs: NO_TIMEOUT };
const line = (text: string) =>
  `pipeline\tRun Shipwright pipeline\t2026-12-27T01:02:03.1234567Z ${text}\n`;

function strategy(fx: Partial<Fixture>, category = "BUILD_FAILURE") {
  const all = { ...LOG, ...fx };
  return withSandbox(all, (env, sb) => run(env, sb, all, STRATEGY, { ERROR_CATEGORY: category }));
}

function lastError(logFailed: string) {
  const fx = { ...LOG, logFailed };
  return withSandbox(fx, (env, sb) => run(env, sb, fx, CATEGORIZE, {})).stdout;
}

describe("a retry goes on with the run that failed", () => {
  const kept = { name: "waiting-run-42", expired: false, workflow_run: { head_branch: "main" } };

  test("when that run kept itself", () => {
    const { code, out } = strategy({ kept: [kept] });
    expect([code, out.should_retry, out.resume_run]).toEqual([0, "true", "100"]);
  });

  test("and starts a new one when nothing was kept, it expired, or it is another branch's", () => {
    const gone = [
      [],
      [{ ...kept, expired: true }],
      [{ ...kept, workflow_run: { head_branch: "x" } }],
    ];
    for (const list of gone) {
      const { code, out } = strategy({ kept: list });
      expect([code, out.should_retry, out.resume_run]).toEqual([0, "true", ""]);
    }
  });

  test("the pipeline is told which run, and the issue too", () => {
    expect(stepNamed("Dispatch retry pipeline").run).toContain('-f resume_run="$RESUME_RUN"');
    expect(stepNamed("Post retry comment with root cause").run).toContain("goes on where the run");
  });
});

test("a closed issue gets no retry and no escalation", () => {
  for (const category of ["BUILD_FAILURE", "INVALID_INPUT"]) {
    const { code, out } = strategy({ issue: { state: "CLOSED" } }, category);
    expect([code, out.should_retry, out.skip_reason]).toEqual([0, "false", "closed"]);
  }
});

describe("the cause of a failure", () => {
  test("is what the pipeline said about the stage, not the last line with 'fail' in it", () => {
    const log =
      line("  ✗ Stage steward failed: PR #7 not green after 60 min; left open") +
      line("Pipeline failed with exit code 1 — failing job to trigger auto-retry");
    expect(lastError(log)).toContain(
      "Last error: steward: PR #7 not green after 60 min; left open\n",
    );
  });

  test("is else the last line that names an error, without GitHub's columns", () => {
    expect(lastError(line("error: disk is on fire") + line("done"))).toContain(
      "Last error: error: disk is on fire\n",
    );
  });
});

describe("work that is already done (ADR-0094)", () => {
  const why = "build: already done: the goal is already met on the base (commit 7329100)";
  const log = { ...LOG, logFailed: line(`  ✗ Stage ${why.replace(":", " failed:")}`) };
  const say = (issue: object) =>
    withSandbox({ ...log, api: JSON.stringify(issue) }, (env, sb) => {
      const step = stepNamed("Say that the work is already done");
      const { code } = run(env, sb, log, step, { LAST_ERROR: why });
      const body = readFileSync(join(sb.work, "already-done-body.md"), "utf8");
      return { code, body, calls: readFileSync(sb.calls, "utf8") };
    });
  const retro = {
    user: { login: "github-actions[bot]" },
    labels: [{ name: "retro" }],
    body: "<!-- shipwright-retro: 4fb42d7e -->\nFound by",
  };

  test("gets no retry, and is not called invalid", () => {
    expect(lastError(log.logFailed)).toContain(`Last error: ${why}\n`);
    const { out } = withSandbox(log, (env, sb) =>
      run(env, sb, log, STRATEGY, { ERROR_CATEGORY: "INVALID_INPUT", LAST_ERROR: why }),
    );
    expect([out.should_retry, out.skip_reason]).toEqual(["false", "already_done"]);
  });

  test("closes an issue that the retro filed", () => {
    const { code, body, calls } = say(retro);
    expect(code).toBe(0);
    expect(body).toContain("> the goal is already met on the base (commit 7329100)");
    expect(calls).toContain("issue close 42 --repo owner/repo --reason completed");
  });

  test("leaves every other issue to a person", () => {
    for (const other of [
      { ...retro, user: { login: "mallory" } },
      { ...retro, labels: [] },
      { ...retro, body: null },
    ]) {
      const { code, body, calls } = say(other);
      expect(code).toBe(0);
      expect(body).toContain("Close the issue if that is right.");
      expect(calls).not.toContain("issue close");
    }
  });
});

test("a retry that a closed gate refused is asked for again, the oldest first (ADR-0094)", () => {
  const now = Date.parse("2026-12-27T12:00:00Z") / 1000;
  const ago = (min: number) => new Date((now - min * 60) * 1000).toISOString().replace(".000", "");
  const refused = (...runs: readonly [id: number, created: number, updated: number][]) => {
    const workflow_runs = runs.map(([id, c, u]) => ({
      id,
      created_at: ago(c),
      updated_at: ago(u),
    }));
    const fx = { ...LOG, api: JSON.stringify({ workflow_runs }) };
    return withSandbox(fx, (env, sb) => {
      const script = join(REPO, "scripts/ci/refused-retry.sh");
      const step = { run: `bash "${script}"` };
      const { code, stdout } = run(env, sb, fx, step, { GH_REPO: "o/r", NOW_EPOCH: String(now) });
      return [code, stdout.trim()];
    });
  };
  expect(refused([1, 50, 45], [2, 300, 290], [3, 60, 20])).toEqual([0, "2"]);
  expect(refused([1, 20, 15], [2, 27 * 60, 40])).toEqual([0, ""]);
  expect(refused()).toEqual([0, ""]);
});
