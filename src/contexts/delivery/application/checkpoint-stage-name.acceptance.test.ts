import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runCheckpoint } from "./checkpoint";

const DIR = "/repo/.claude/pipeline-artifacts/checkpoints";
const BAD = ["../../x", "a/b", "v1.2"];

async function run(argv: string[], fake = fakeWorkspace()) {
  const code = await runCheckpoint(argv, fake.ws, fake.io, 0);
  const out = fake.output();
  return { code, out, said: `${out}\n${fake.errors()}`, files: fake.files };
}

/** A refusal: non-zero, names the stage, and the files are exactly as before. */
async function expectRefused(argv: string[], stage: string) {
  const files = {
    [`${DIR}/${stage}-checkpoint.json`]: '{"secret":"kept-checkpoint"}',
    [`${DIR}/${stage}-claude-context.json`]: '{"goal":"kept-context"}',
  };
  const seeded = argv[0]?.startsWith("save") ? {} : files;
  const got = await run(argv, fakeWorkspace({ files: seeded }));
  expect({ argv, refused: got.code !== 0 }).toEqual({ argv, refused: true });
  expect(got.said).toContain(stage);
  expect(got.said).not.toContain("kept-");
  expect(Object.fromEntries(got.files)).toEqual(seeded);
}

describe("checkpoint stage names", () => {
  test("AC-1: save refuses an unsafe stage name and writes no file", async () => {
    for (const stage of BAD) {
      await expectRefused(["save", "--stage", stage, "--git-sha", "abc1234"], stage);
      await expectRefused(["save", `--stage=${stage}`, "--git-sha", "abc1234"], stage);
    }
  });

  test("AC-2: every other subcommand taking a stage refuses the same names", async () => {
    for (const stage of BAD) {
      for (const cmd of ["restore", "clear", "save-context", "restore-context"]) {
        await expectRefused([cmd, "--stage", stage], stage);
        await expectRefused([cmd, `--stage=${stage}`], stage);
      }
      await expectRefused(["restore-context", stage], stage);
    }
  });

  test("AC-3: compound_quality and t-1 work while their near misses are refused", async () => {
    for (const stage of ["compound_quality", "t-1"]) {
      const fake = fakeWorkspace({ env: { SW_LOOP_GOAL: "ship it" } });
      const step = async (cmd: string, ...more: string[]) => {
        const got = await run([cmd, "--stage", stage, ...more], fake);
        expect({ cmd, stage, code: got.code }).toEqual({ cmd, stage, code: 0 });
        return got.out;
      };
      await step("save", "--git-sha", "abc1234");
      expect(JSON.parse(await step("restore")).stage).toBe(stage);
      await step("save-context");
      expect(await step("restore-context")).toContain('RESTORED_GOAL="ship it"');
      await step("clear");
      expect(fake.files.size).toBe(0);
    }
    for (const stage of ["compound.quality", "t/1"]) {
      await expectRefused(["save", "--stage", stage, "--git-sha", "abc1234"], stage);
    }
  });
});
