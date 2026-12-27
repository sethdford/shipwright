import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runCheckpoint } from "./checkpoint";

const PATH = "/repo/.claude/pipeline-artifacts/checkpoints/t-checkpoint.json";

async function save(args: string[], files: Record<string, string> = {}) {
  const fake = fakeWorkspace({ files });
  const argv = ["save", "--stage", "t", "--git-sha", "abc1234", ...args];
  const code = await runCheckpoint(argv, fake.ws, fake.io, 0);
  const raw = fake.files.get(PATH);
  return { ...fake, code, raw, saved: raw === undefined ? undefined : JSON.parse(raw) };
}

describe("checkpoint save --tests-passing", () => {
  test("AC-1: false saves failing tests and list shows them as failing", async () => {
    const run = await save(["--tests-passing", "false"]);
    expect(run.code).toBe(0);
    expect(run.saved?.tests_passing).toBe(false);
    run.output();
    await runCheckpoint(["list"], run.ws, run.io, 0);
    expect(run.output()).toContain("tests:✗");
  });

  test("AC-2: the bare option and true save passing tests, false does not", async () => {
    const cases: [string[], boolean][] = [
      [["--tests-passing"], true],
      [["--tests-passing", "--loop-state", "running"], true],
      [["--tests-passing", "true"], true],
      [["--tests-passing", "false", "--loop-state", "running"], false],
    ];
    for (const [args, expected] of cases) {
      const run = await save(args);
      expect({ args, code: run.code, passing: run.saved?.tests_passing }).toEqual({
        args,
        code: 0,
        passing: expected,
      });
      if (args.includes("--loop-state")) expect(run.saved?.loop_state).toBe("running");
    }
  });

  test("AC-3: any other word is refused, named, and nothing is saved", async () => {
    const old = '{"stage":"t","tests_passing":false}\n';
    for (const word of ["maybe", "yes"]) {
      for (const before of [undefined, old]) {
        const run = await save(["--tests-passing", word], before ? { [PATH]: before } : {});
        expect(run.code).not.toBe(0);
        expect(`${run.errors()}\n${run.output()}`).toContain(word);
        expect(run.raw).toBe(before);
        expect(run.files.size).toBe(before ? 1 : 0);
      }
    }
  });
});
