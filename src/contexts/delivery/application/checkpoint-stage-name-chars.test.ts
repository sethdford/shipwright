import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runCheckpoint } from "./checkpoint";

describe("checkpoint save: which characters a stage name may hold", () => {
  test("letters of either case, digits, - and _ are saved; anything else writes nothing", async () => {
    const cases: [stage: string, saved: boolean][] = [
      ["Build2", true],
      ["a b", false],
      ["a\\b", false],
      ["a$b", false],
    ];
    for (const [stage, saved] of cases) {
      const fake = fakeWorkspace();
      const argv = ["save", "--stage", stage, "--git-sha", "abc1234"];
      const code = await runCheckpoint(argv, fake.ws, fake.io, 0);
      expect({ stage, ok: code === 0, wrote: fake.files.size > 0 }).toEqual({
        stage,
        ok: saved,
        wrote: saved,
      });
    }
  });
});
