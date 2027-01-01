import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTestEnv, type TestEnv } from "../../src/testing/test-env";

/** ADR-0103: what a run on GitHub leaves behind is all that later runs can be judged by. */
const SCRIPT = resolve("scripts/ci/run-outcome.sh");
const OUTCOME = ".claude/pipeline-artifacts/run-outcome.json";
const STATE = ".claude/pipeline-state.md";
let env: TestEnv;
beforeEach(() => {
  env = createTestEnv();
});
afterEach(() => env.cleanup());

function record(files: Readonly<Record<string, string>>, size = "fast") {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(env.root, path, ".."), { recursive: true });
    writeFileSync(join(env.root, path), text);
  }
  const log = join(env.root, "state", "events.jsonl");
  const { exitCode } = Bun.spawnSync(["bash", SCRIPT, log], {
    cwd: env.root,
    env: {
      ...{
        PATH: "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin",
        HOME: env.home,
        GITHUB_RUN_ID: "42",
        GITHUB_SHA: "abc",
      },
      ...{ GITHUB_REPOSITORY: "Own/Repo", ISSUE_NUMBER: "7", ISSUE_SIZE: size },
    },
  });
  expect(exitCode).toBe(0);
  return existsSync(log) ? JSON.parse(readFileSync(log, "utf8")) : null;
}

const state = (status: string) =>
  [
    ...["run_id: pipeline-1", `status: ${status}`, 'current_stage: "build"', "pipeline: standard"],
    ...["started_at: 2026-12-30T10:00:00.123Z", "updated_at: 2026-12-30T10:05:00.456Z", ""],
  ].join("\n");

describe("run-outcome.sh", () => {
  test("adds the GitHub run and the size to the event that the run wrote", () => {
    const event = { type: "pipeline.completed", timeline: [{ stage: "build" }] };
    expect(record({ [OUTCOME]: JSON.stringify(event) })).toEqual({
      ...{ ...event, gh_run_id: "42", main_sha: "abc", size: "fast" },
    });
  });

  test("a run that was cut off is recorded from its state file", () => {
    const event = record({ [STATE]: state("running") }, "$(evil)");
    expect(event).toMatchObject({
      ...{ type: "pipeline.stopped", run_id: "pipeline-1", issue: 7, repo: "own/repo" },
      ...{ failed_stage: "build", template: "standard" },
    });
    expect(event).not.toHaveProperty("size");
    expect(event.duration_s - event.timeline[0].seconds).toBe(300);
  });

  test("nothing is recorded for a run that waits, never began, or left broken files", () => {
    expect(record({})).toBeNull();
    expect(record({ [STATE]: state("waiting_approval") })).toBeNull();
    expect(record({ [STATE]: "status: running\n" })).toBeNull();
    expect(record({ [OUTCOME]: "{" })).toBeNull();
  });
});

test("the triage reads how earlier runs went before it asks for the odds, and each run adds its own", () => {
  const text = readFileSync(".github/workflows/shipwright-pipeline.yml", "utf8");
  const steps = [
    "run: scripts/ci/state-sync.sh restore\n",
    'predict risk --issue "$ISSUE_NUMBER" --size "$ISSUE_SIZE"',
    'shipwright pipeline "$VERB"',
    'scripts/ci/run-outcome.sh "$HOME/.shipwright/events.jsonl"',
    "state-sync.sh persist pipeline ledger lessons",
  ].map((s) => text.indexOf(s));
  expect(steps).not.toContain(-1);
  expect(steps).toEqual([...steps].sort((a, b) => a - b));
});

test("the triage has what predict needs before it asks for the odds", () => {
  const text = readFileSync(".github/workflows/shipwright-pipeline.yml", "utf8");
  const triage = text.slice(text.indexOf("\n  triage:\n"), text.indexOf("\n  split:\n"));
  const steps = ["uses: oven-sh/setup-bun@", "run: bun install ", "predict risk --issue"].map((s) =>
    triage.indexOf(s),
  );
  expect(steps).not.toContain(-1);
  expect(steps).toEqual([...steps].sort((a, b) => a - b));
});
