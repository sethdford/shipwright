import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runCheckpoint } from "./checkpoint";

const NOW = Date.parse("2026-06-15T12:00:00.000Z");
const path = (stage: string) =>
  `/repo/.claude/pipeline-artifacts/checkpoints/${stage}-checkpoint.json`;
const aged = (stage: string, hours: number): [string, string] => [
  path(stage),
  JSON.stringify({ stage, created_at: new Date(NOW - hours * 3_600_000).toISOString() }),
];
const AGES = { fresh: 1 / 3600, young: 23, old: 25, ancient: 48 };
const workspace = () =>
  fakeWorkspace({ files: Object.fromEntries(Object.entries(AGES).map(([s, h]) => aged(s, h))) });

async function refused(args: string[], value: string) {
  const fake = workspace();
  const code = await runCheckpoint(["expire", ...args], fake.ws, fake.io, NOW);
  const said = `${fake.errors()}\n${fake.output()}`;
  expect({ args, failed: code !== 0, left: fake.files.size }).toEqual({
    args,
    failed: true,
    left: 4,
  });
  expect(said).toContain(value);
  return fake;
}

describe("checkpoint expire --hours", () => {
  test("AC-1: zero and negative hours are refused, named, and delete nothing", async () => {
    for (const value of ["-1", "0", "-7"]) await refused(["--hours", value], value);
    await refused(["--hours=-1"], "-1");
  });

  test("AC-2: after a refusal, a number above 0 expires only older checkpoints", async () => {
    for (const [hours, left] of [
      ["24", ["fresh", "young"]],
      ["47", ["fresh", "young", "old"]],
    ] as const) {
      const fake = await refused(["--hours", "-1"], "-1");
      expect(await runCheckpoint(["expire", "--hours", hours], fake.ws, fake.io, NOW)).toBe(0);
      expect([...fake.files.keys()].sort()).toEqual(left.map(path).sort());
      expect(fake.output()).toContain(
        `Expired ${4 - left.length} checkpoint(s) older than ${hours}h`,
      );
    }
  });

  test("AC-3: a value that is not a number is refused, named, and deletes nothing", async () => {
    for (const value of ["abc", "12h"]) await refused(["--hours", value], value);
  });
});
