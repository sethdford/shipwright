import { expect, test } from "bun:test";
import { captureIO } from "../../../testing/cli-harness";
import { endedRun, LAST_END } from "../../../testing/past-runs";
import { type RetroStore, runRetro } from "./retro";

function world(repo?: string) {
  const saved: string[] = [];
  const events = [
    endedRun(500, false, { reason: "older than two weeks", repo: "o/r" }),
    endedRun(9, false, { reason: "ours", repo: "o/r" }),
    endedRun(8, false, { reason: "theirs", repo: "o/x" }),
    endedRun(7, true, { repo: "o/r" }),
  ];
  const store: RetroStore = {
    readEvents: async () => events,
    listRetroFiles: async () => [],
    saveRetroReport: async (_name, text) => void saved.push(text),
    nowIso: () => new Date(LAST_END * 1000).toISOString(),
    repoName: async () => repo,
  };
  const run = async (...args: string[]) => {
    const io = captureIO();
    const code = await runRetro(args, store, "1", io);
    return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
  };
  return { run, saved };
}

test("actions are for this repository and the last two weeks, or as many days as asked", async () => {
  const { run } = world("o/r");
  const usual = (await run("actions")).out;
  expect(usual).toContain("1 of 2 runs shipped in the last 14 days");
  expect(usual).toContain("build: ours");
  expect(usual).not.toContain("theirs");
  expect((await run("actions", "--days", "30")).out).toContain("older than two weeks");
  expect(await run("actions", "--days", "x")).toMatchObject({ code: 2 });
  expect((await world().run("actions")).out).toContain("theirs");
});

test("generate saves the same actions", async () => {
  const { run, saved } = world("o/r");
  expect((await run("generate")).code).toBe(0);
  expect(saved[0]).toContain("build: ours");
});
