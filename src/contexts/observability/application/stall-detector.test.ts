import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runStallDetector } from "./stall-detector";

const NOW = Date.parse("2026-12-25T10:10:00Z");
const DIR = "/home/.shipwright/heartbeats";
const beat = (at: string, pid = 41) => JSON.stringify({ pid, updated_at: `2026-12-25T10:${at}Z` });

function detector(command = "bun /sw/src/cli.ts pipeline start --issue 7") {
  let sleeps = 0;
  const w = fakeWorkspace({
    files: { [`${DIR}/works.json`]: beat("09:40"), [`${DIR}/hangs.json`]: beat("02:00") },
    answer: ([name]) => {
      if (name === "sleep") return { exitCode: ++sleeps < 3 ? 0 : 143 };
      return { exitCode: 0, stdout: name === "ps" ? command : "" };
    },
  });
  const run = (...args: string[]) => runStallDetector(args, w.ws, w.io, () => NOW);
  return { ...w, run };
}

describe("stall-detector", () => {
  test("knows a run that hangs from one that works", async () => {
    const d = detector();
    expect(await d.run("check")).toBe(0);
    expect(JSON.parse(d.output())).toMatchObject({ pipeline_count: 2, stalled: ["hangs"] });
    const people = detector();
    await people.run("status");
    expect(people.output()).toBe("2 running, 1 stalled\n  ⚠ hangs: no heartbeat for 8 min");
  });

  test("tells of a stalled run once while it watches", async () => {
    const d = detector();
    expect(await d.run("watch")).toBe(0);
    expect(d.output().match(/hangs: no heartbeat/g)).toHaveLength(1);
  });

  test("stops the run itself, not only its heartbeat", async () => {
    const d = detector();
    expect(await d.run("abort", "hangs")).toBe(0);
    expect(d.ran).toContainEqual(["kill", "-TERM", "41"]);
    expect(d.files.has(`${DIR}/hangs.json`)).toBe(false);
  });

  test("never stops another program that has the process number now", async () => {
    const d = detector("vim notes.md");
    expect(await d.run("abort", "hangs")).toBe(0);
    expect(d.ran.some(([name]) => name === "kill")).toBe(false);
    expect(d.output()).toContain("no longer running");
  });

  test("refuses a job that has no heartbeat, and a path", async () => {
    const d = detector();
    expect(await d.run("abort", "nobody")).toBe(1);
    expect(await d.run("abort", "../../secret")).toBe(1);
    expect(await d.run("abort")).toBe(1);
  });
});
