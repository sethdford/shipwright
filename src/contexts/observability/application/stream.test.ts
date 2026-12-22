import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runStream } from "./stream";

/** A tmux with one team, whose screen moves on each time it is looked at. */
function setup() {
  const tmux = { runs: true, screens: ["one\ntwo\n", "two\nthree\n"] };
  const alive = new Set<string>();
  const world = fakeWorkspace({
    files: { "/pkg/src/cli.ts": "" },
    answer: ([program, verb, pid]) => {
      if (program === "kill" && verb === "-0") return { exitCode: alive.has(pid ?? "") ? 0 : 1 };
      if (program === "kill") return { exitCode: alive.delete(verb ?? "") ? 0 : 1 };
      if (!tmux.runs) return { exitCode: 1, stderr: "no server running" };
      if (verb === "list-panes") return { stdout: "%1|claude-web|builder\n" };
      return { stdout: tmux.screens.length > 1 ? tmux.screens.shift() : tmux.screens[0] };
    },
  });
  const run = (...args: string[]) => runStream(args, world.ws, world.io);
  return { ...world, tmux, alive, run };
}

describe("shipwright stream", () => {
  test("starts a collector once, and stops it", async () => {
    const { run, spawned, alive, output, errors } = setup();
    expect(await run("start", "web")).toBe(0);
    expect(output()).toBe("Stream collector started (PID 4242); 1 agent pane(s) now.");
    expect(spawned).toEqual([["bun", "/pkg/src/cli.ts", "stream", "collect", "web"]]);
    alive.add("4242");
    expect(await run("start")).toBe(1);
    expect(errors()).toContain("already running (PID 4242)");
    expect(await run("stop")).toBe(0);
    expect(alive.size).toBe(0);
    expect(await run("stop")).toBe(1);
    expect(errors()).toBe("Stream collector is not running.");
  });

  test("says so when tmux does not run, and starts nothing", async () => {
    const { run, tmux, spawned, errors } = setup();
    tmux.runs = false;
    expect(await run("start")).toBe(1);
    expect(errors()).toContain("tmux is not running");
    expect(spawned).toEqual([]);
  });

  test("records each line once, until tmux ends", async () => {
    const { run, tmux, io, output, errors, ws } = setup();
    let looks = 0;
    const sleep = async () => {
      if (++looks === 3) tmux.runs = false;
    };
    expect(await runStream(["collect"], ws, { ...io, sleep })).toBe(1);
    expect(errors()).toContain("tmux is not running");
    expect(await run("replay", "web", "builder")).toBe(0);
    expect(output().match(/one|two|three/g)).toEqual(["one", "two", "three"]);
    expect(await run("replay", "web", "builder", "1")).toBe(0);
    expect(output()).toMatch(/builder: three$/);
    expect(await run("list")).toBe(0);
    expect(output()).toContain("web/builder  3 lines");
  });

  test("watch shows what is there and what comes, and ends with the collector", async () => {
    const { run, alive, io, output, errors, ws } = setup();
    await run("start");
    alive.add("4242");
    output();
    const sleep = async () => {
      await Bun.sleep(2);
      await run("config", "max_lines", "100");
      alive.clear();
    };
    expect(await runStream(["watch", "web"], ws, { ...io, sleep })).toBe(1);
    expect(output().match(/builder: \w+/g)).toEqual(["builder: one", "builder: two"]);
    expect(errors()).toContain("not running; that was all");
    expect(await run("watch", "nobody")).toBe(1);
    expect(errors()).toBe("No stream data for team nobody");
  });

  test("keeps the settings, and refuses what it can't use", async () => {
    const { run, output, errors } = setup();
    expect(await run("config", "max_lines", "2")).toBe(0);
    output();
    await run("config");
    expect(JSON.parse(output())).toEqual({ capture_interval_seconds: 1, max_lines: 2 });
    for (const bad of [
      ["config", "color", "red"],
      ["config", "max_lines", "many"],
      ["replay", "web"],
      ["replay", "..", "x"],
      ["replay", "web", "builder", "-1"],
      ["replay", "web", "builder"],
      ["start", "../x"],
      ["watch"],
      ["dance"],
    ]) {
      expect(await run(...bad)).toBe(1);
      expect(errors()).not.toBe("");
    }
    await run("list");
    expect(output()).toBe("No streams recorded.");
    expect(await run("help")).toBe(0);
  });
});
