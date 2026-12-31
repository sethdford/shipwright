import { describe, expect, test } from "bun:test";
import { TRIAL_FILE, type TrialArm } from "../../../shared/kernel/model-trial";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { endedRun, manyRuns } from "../../../testing/past-runs";
import { runOptimize } from "./optimize";

const FILE = `/repo/${TRIAL_FILE}`;
const trial = { id: "build-sonnet", stage: "build", model: "sonnet", runs: 20 };
const costly = manyRuns(20, (i, ago) =>
  endedRun(ago, i % 10 > 0, { template: i < 10 ? "tdd" : "autonomous" }, [
    ["plan", 2, 0.3, "opus"],
    ["build", 10, 4, "opus"],
    ["review", 3, 6, "opus"],
  ]),
);

async function run(args: string[], events: readonly RunEvent[], files = {}) {
  const world = fakeWorkspace({ events, files });
  const code = await runOptimize(args, world.ws, world.io);
  return { code, out: world.output(), err: world.errors(), files: world.files };
}

/** A finished or half finished trial, in which each side ships that many of its runs. */
const tried = (runs: number, shipped: Readonly<Record<TrialArm, number>>, usd = 1) =>
  (["usual", "other"] as const).flatMap((arm, side) =>
    manyRuns(runs, (i, ago) =>
      endedRun(ago + side * 100, i < shipped[arm], { trial: { id: trial.id, arm } }, [
        ["build", 10, arm === "usual" ? 4 : usd],
      ]),
    ),
  );
const verdict = async (events: readonly RunEvent[]) =>
  (await run(["trial"], events, { [FILE]: JSON.stringify(trial) })).out;

describe("optimize", () => {
  test("report compares the settings, says where the money goes, and names one thing to try", async () => {
    const { code, out } = await run(["report"], costly);
    expect(code).toBe(0);
    expect(out).toContain("20 (18 succeeded, 90% pass rate)");
    expect(out).toContain("autonomous: 9 of 10 runs shipped, 15 min, $11.44 for each");
    expect(out).toContain("no clear difference: 0 points");
    // The review costs more, but what checks the work is never put on trial.
    expect(out).toContain("review: 20% of the time, 58% of the money (opus)");
    expect(out).toContain("Try next: sonnet for build, which takes 39% of the money now.");
  });

  test("a group of a few runs proves nothing, and a clear difference is one", async () => {
    const mixed = (worse: number) =>
      manyRuns(40, (i, ago) =>
        endedRun(ago, i >= worse || i % 4 === 0, { topology: i < worse ? "trio" : "duo" }),
      );
    expect((await run(["report"], mixed(5))).out).toContain("too few runs to compare");
    expect((await run(["report"], mixed(16))).out).toContain("ships less: -75 points");
  });

  test("tune saves the report it prints", async () => {
    const { out, files } = await run(["tune"], costly);
    expect(files.get("/home/.shipwright/optimization/last-report.txt")).toBe(out);
  });

  test("propose writes a trial only when asked, and never over another one", async () => {
    const shown = await run(["propose"], costly);
    expect(shown.out).toContain('"id": "build-sonnet"');
    expect(shown.files.size).toBe(0);
    const written = await run(["propose", "plan", "haiku", "--runs", "30", "--write"], costly);
    expect(JSON.parse(written.files.get(FILE) ?? "")).toEqual({
      ...{ id: "plan-haiku", stage: "plan", model: "haiku", runs: 30 },
    });
    const again = await run(["propose", "--write"], costly, { [FILE]: "{}" });
    expect(again).toMatchObject({ code: 1 });
    expect(again.err).toContain("already holds a trial");
  });

  test("propose refuses what a run would refuse", async () => {
    expect(await run(["propose", "review", "haiku"], costly)).toMatchObject({
      ...{ code: 2, err: "stage must be one of plan, design, build, steward" },
    });
    expect((await run(["propose", "--runs", "3"], costly)).code).toBe(2);
    expect((await run(["propose"], [])).out).toContain("Nothing to try");
  });

  test("a trial has no verdict before both sides have all their runs", async () => {
    expect(await verdict(tried(19, { usual: 19, other: 0 }))).toContain("Still running: 19 of 20");
    expect(await verdict(tried(20, { usual: 19, other: 5 }))).toContain("Drop it");
    expect(await verdict(tried(20, { usual: 20, other: 20 }))).toContain("Adopt it");
    // As good, but not cheaper; and cheaper, but possibly much worse.
    expect(await verdict(tried(20, { usual: 20, other: 20 }, 4))).toContain("Keep the usual model");
    expect(await verdict(tried(20, { usual: 20, other: 17 }))).toContain("Keep the usual model");
  });

  test("a broken trial file is an error, and none is said", async () => {
    expect((await run(["trial"], [])).out).toContain("No trial here");
    const broken = { [FILE]: "{" };
    expect(await run(["trial"], [], broken)).toMatchObject({ code: 1 });
    expect((await run(["report"], costly, broken)).err).toContain("not valid JSON");
  });

  test.each([
    [{ utilization_pct: 90, trim_ratio: 5 }, "high_utilization"],
    [{ utilization_pct: 50, trim_ratio: 40 }, "high_trim"],
    [{ utilization_pct: 50, trim_ratio: 5 }, "healthy"],
    [{ type: "other" }, "no_data"],
  ])("context-efficiency reads %o as %s", async (event, status) => {
    const { out } = await run(["context-efficiency"], [event as unknown as RunEvent]);
    expect(JSON.parse(out).status).toBe(status);
  });

  test("quality-index looks at the last ten runs, and has no score without any", async () => {
    const bad = [1, 11, 12];
    const runs = manyRuns(12, (_, ago) => endedRun(ago, !bad.includes(ago)));
    expect((await run(["quality-index"], runs)).out).toBe("Quality Index: 90% (last 10 runs)");
    expect(await run(["quality-index"], [])).toMatchObject({ code: 1 });
  });

  test("help is the default, and an unknown command is an error", async () => {
    expect((await run([], [])).out).toContain("shipwright optimize <command>");
    expect(await run(["nope"], [])).toMatchObject({ code: 1, err: "Unknown command: nope" });
  });
});
