import { expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { fakeSafetyPorts, fixedIssues } from "../../../testing/fake-safety-ports";
import { runDaemonPatrol } from "./daemon-patrol";

const DAY = 86_400;
const SYMPTOM = "adds > two numbers";

/** A patrol that runs day after day on a repository where builds fail in the same way. */
function days() {
  const safety = fakeSafetyPorts({ issues: fixedIssues(ok([])) });
  const { ports, controls } = createFakeDaemonPorts({ safety });
  const failAt = (...daysAgo: readonly number[]) => {
    const now = controls.nowMs / 1000;
    const seenAt = daysAgo.map((d) => now - d * DAY);
    const seenCount = seenAt.length;
    controls.recurringFailures = [{ pattern: SYMPTOM, stage: "test", seenCount, seenAt }];
  };
  const patrol = async () => {
    const before = controls.githubWriter.writes.length;
    const done = await runDaemonPatrol(ports, { dryRun: false, noGithub: false });
    if (!done.ok) throw new Error(done.error.message);
    const made = controls.githubWriter.writes.slice(before);
    return made.map((w) => (w.detail as { title: string }).title);
  };
  const shows = (issue: number, title: string, closedDaysAgo: number | null) => {
    const ms = controls.nowMs - (closedDaysAgo ?? 0) * DAY * 1000;
    const closedAt = closedDaysAgo === null ? null : new Date(ms).toISOString();
    controls.issuesNow.set(issue, { title, closedAt });
  };
  const first = controls.githubWriter.nextPatrolIssue;
  return { controls, failAt, patrol, shows, first };
}

test("a problem gets one issue while that issue is open", async () => {
  const { controls, failAt, patrol, shows, first } = days();
  failAt(1, 2, 3);
  const [title = ""] = await patrol();
  expect(title).toContain(SYMPTOM);
  shows(first, title, null);
  controls.nowMs += DAY * 1000;
  failAt(0, 1, 2, 3);
  expect(await patrol()).toEqual([]);
});

test("a problem that came back after its issue was closed gets a new one", async () => {
  const { failAt, patrol, shows, first } = days();
  failAt(1, 2, 3);
  const [title = ""] = await patrol();
  shows(first, title, 2.5);
  expect(await patrol()).toEqual([]); // Only two of the failures are newer than the fix.
  failAt(0, 1, 2);
  expect(await patrol()).toEqual([title]);
});

test("a changed number in the title is no new problem", async () => {
  const { controls, patrol, shows, first } = days();
  controls.scripts = ["sw-a.sh"];
  const [title = ""] = await patrol();
  shows(first, title, null);
  controls.scripts = ["sw-a.sh", "sw-b.sh"];
  expect(await patrol()).toEqual([]);
  shows(first, title, 1);
  expect(await patrol()).toEqual(["[Patrol] 2 script(s) without test suites"]);
});

test("what a person closed and is still the same stays closed", async () => {
  const { controls, patrol, shows, first } = days();
  controls.scripts = ["sw-a.sh"];
  const [title = ""] = await patrol();
  shows(first, title, 30);
  expect(await patrol()).toEqual([]);
});

test("the number of another repository's issue says nothing about this one", async () => {
  const { controls, patrol, shows, first } = days();
  controls.scripts = ["sw-a.sh"];
  await patrol();
  shows(first, "A login page", null);
  expect(await patrol()).toEqual(["[Patrol] 1 script(s) without test suites"]);
  // GitHub is written to once for each key.
  expect(new Set(controls.githubWriter.writes.map((w) => w.key)).size).toBe(2);
});
