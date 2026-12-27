import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runCheckpoint } from "./checkpoint";

const PATH = "/repo/.claude/pipeline-artifacts/checkpoints/t-checkpoint.json";
const OLD = '{"stage":"t","iteration":3}\n';

async function save(args: string[], before?: string) {
  const fake = fakeWorkspace({ files: before ? { [PATH]: before } : {} });
  const argv = ["save", "--stage", "t", "--git-sha", "f00d", ...args];
  const code = await runCheckpoint(argv, fake.ws, fake.io, 0);
  const said = `${fake.errors()}\n${fake.output()}`;
  return { code, said, raw: fake.files.get(PATH), count: fake.files.size };
}

async function expectRefused(value: string) {
  for (const before of [undefined, OLD]) {
    const run = await save(["--iteration", value], before);
    expect({ value, refused: run.code !== 0 }).toEqual({ value, refused: true });
    expect(run.said).toContain(value);
    expect(run.raw).toBe(before);
    expect(run.count).toBe(before ? 1 : 0);
  }
}

describe("checkpoint save --iteration", () => {
  test("AC-1: a value that is not a whole number is refused, named, and not saved", async () => {
    for (const value of ["abc", "-4", "1.5"]) await expectRefused(value);
  });

  test("AC-2: 0 and 7 are saved as given, while digits with other text are refused", async () => {
    for (const n of [0, 7]) {
      const run = await save(["--iteration", String(n)], OLD);
      expect(run.code).toBe(0);
      expect(JSON.parse(run.raw ?? "{}").iteration).toBe(n);
      expect(run.said).toContain(`(iteration ${n})`);
    }
    await expectRefused("7abc");
  });
});
