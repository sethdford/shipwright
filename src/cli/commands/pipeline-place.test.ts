import { expect, test } from "bun:test";
import type { PipelinePlacePort } from "../../contexts/delivery";
import { ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { makePipelinePorts } from "../../testing/fake-pipeline-ports";
import { pipelineCommand } from "./pipeline";

/** A place that writes down what was asked of it. */
function fakePlace() {
  const asked: unknown[] = [];
  const pipelinePlace: PipelinePlacePort = {
    enter: (dir) => {
      asked.push(["enter", dir]);
      return ok(undefined);
    },
    ownCheckout: async (name) => {
      asked.push(["checkout", name]);
      const remove = async () => {
        asked.push(["remove", name]);
        return ok(undefined);
      };
      return ok({ path: `/own/${name}`, packages: "", remove });
    },
    inBackground: async (args, logName) => {
      asked.push(["background", args, logName]);
      return { pid: 7, logPath: `/logs/${logName}.log` };
    },
  };
  return { asked, pipelinePlace };
}

async function start(...args: string[]) {
  const io = captureIO();
  const { asked, pipelinePlace } = fakePlace();
  const told: string[] = [];
  const { ports } = makePipelinePorts();
  const pipeline = {
    ...ports,
    notify: async (url: string, text: string) => void told.push(`${url} ${text}`),
  };
  const ctx = commandContext(io, undefined, {}, undefined, { pipeline, pipelinePlace });
  const code = await pipelineCommand.run(["start", "--goal", "Add <x>", "--local", ...args], ctx);
  return { code, asked, told, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
}

test("--detach hands the same run to the background and returns", async () => {
  const r = await start("--worktree=blue", "-d");
  const words = ["pipeline", "start", "--goal", "Add <x>", "--local", "--worktree=blue"];
  expect(r.asked).toEqual([["background", words, "pipeline-blue"]]);
  expect(r).toMatchObject({ code: 0, told: [] });
  expect(r.out).toContain("/logs/pipeline-blue.log");
});

test("--worktree works in a checkout of its own, which goes when the run is complete", async () => {
  const r = await start("--worktree=blue", "--repo", "/elsewhere", "--skip-gates");
  expect(r.code).toBe(0);
  expect(r.asked).toEqual([
    ["enter", "/elsewhere"],
    ["checkout", "blue"],
    ["remove", "blue"],
  ]);
  const waits = await start("--worktree=blue");
  expect(waits.asked).toEqual([["checkout", "blue"]]);
  expect(waits.out).toContain("The checkout stays: /own/blue");
  const plain = await start();
  expect(plain.asked).toEqual([]);
  expect((await start("--worktree", "--detach", "--dry-run")).asked).toEqual([]);
});

test("a chat channel hears of the start and the end, and useless options are named", async () => {
  const r = await start(
    "--slack-webhook",
    "https://hooks.test/x",
    "--ignore-budget",
    "--skip-gates",
  );
  expect(r.told[0]).toStartWith("https://hooks.test/x Shipwright started: Add &lt;x&gt;");
  expect(r.told[1]).toStartWith("https://hooks.test/x Shipwright finished: Add &lt;x&gt;");
  expect(r.told).toHaveLength(2);
  const waits = await start("--slack-webhook", "https://hooks.test/x");
  expect(waits.told[1]).toContain("Shipwright waits for a person at plan");
  expect(r.err).toContain("--ignore-budget has no effect");
});
