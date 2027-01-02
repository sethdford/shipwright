import { expect, test } from "bun:test";
import type { WorkspaceStore } from "../../shared/kernel/ports";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { predictCommand } from "./predict";

/** `shipwright predict baseline speed <value>`, with the baselines file held in memory. */
function predictor(stored: Record<string, number>) {
  let file = JSON.stringify(stored);
  const workspace = {
    ...{ home: "/h", cwd: "/r", env: {} },
    readText: async () => file,
    writeText: async (_path: string, text: string) => {
      file = text;
    },
    appendText: async () => {},
    runEvents: async () => [],
  } as unknown as WorkspaceStore;
  return {
    saved: () => JSON.parse(file) as Record<string, number>,
    async baseline(value: string) {
      const io = captureIO();
      const ctx = commandContext(io, undefined, {}, undefined, { workspace });
      const code = await predictCommand.run(["baseline", "speed", value], ctx);
      return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
    },
  };
}

const refused: [string, Record<string, number>][] = [
  ["-4", {}],
  ["-0.5", { speed: 10, build: 7 }],
];

test.each(refused)(
  "AC-1: %s seconds is refused by name and saves nothing",
  async (value, stored) => {
    const p = predictor(stored);
    const res = await p.baseline(value);
    expect(res.code).not.toBe(0);
    expect(res.err).toContain(value);
    expect(res.out).not.toContain('"baseline"');
    expect(p.saved()).toEqual(stored);
  },
);

const accepted: [string, Record<string, number>, number][] = [
  ["0", {}, 0],
  ["12.5", {}, 12.5],
  ["12.5", { speed: 10 }, 10.25],
  ["0", { speed: 10 }, 9],
];

test.each(accepted)(
  "AC-2: %s is saved, unmixed with a negative value refused before it (stored %j)",
  async (value, stored, baseline) => {
    const p = predictor(stored);
    await p.baseline("-4");
    const res = await p.baseline(value);
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out)).toEqual({ metric: "speed", baseline });
    expect(p.saved()).toEqual({ speed: baseline });
  },
);
