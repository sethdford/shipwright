import { describe, expect, test } from "bun:test";
import { emptyRepoMemory, type MemoryCliPort } from "../../contexts/learning";
import { ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { memoryCommand } from "./memory";

const NOW = new Date("2026-03-01T12:00:00Z");

/** Runs `memory decay` on fresh decisions that are 20, 45 and 90 days old, each of weight 1. */
async function decay(...args: string[]) {
  const decisions = [20, 45, 90].map((age) => {
    const timestamp = NOW.getTime() / 1000 - age * 86_400;
    return { type: "auth", summary: `${age} days old`, ts: "", weight: 1, timestamp };
  });
  let repo = { ...emptyRepoMemory("abc123456789", "test-org/test-repo"), decisions };
  const before = structuredClone(repo);
  const memory = {
    repoIdentity: async () => ({ repoHash: repo.repo_hash, repoName: repo.repo_name }),
    loadRepoMemory: async () => repo,
    saveRepoMemory: async (next: typeof repo) => {
      repo = next;
      return ok(undefined);
    },
    now: () => NOW,
  } as unknown as MemoryCliPort;
  const io = captureIO();
  const ctx = commandContext(io, undefined, {}, undefined, { memory });
  const code = await memoryCommand.run(["decay", ...args], ctx);
  const weights = repo.decisions.map((d) => d.weight);
  const unchanged = Bun.deepEquals(repo, before);
  return { code, weights, unchanged, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
}

async function expectRefused(value: string) {
  const got = await decay(value);
  expect({ value, unchanged: got.unchanged }).toEqual({ value, unchanged: true });
  expect(got.code).not.toBe(0);
  expect(got.out).not.toContain("Applied memory decay");
  return got;
}

describe("memory decay: the number of days", () => {
  test("AC-1: refuses abc, -5 and 0, names the value and changes nothing", async () => {
    for (const value of ["abc", "-5", "0"]) {
      expect((await expectRefused(value)).err).toContain(value);
    }
  });

  test("AC-2: uses 30 days by default and 60 for 60, but does not read 60abc as 60", async () => {
    expect(await decay()).toMatchObject({ code: 0, weights: [1, 0.5, 0.5] });
    expect(await decay("60")).toMatchObject({ code: 0, weights: [1, 1, 0.5] });
    await expectRefused("60abc");
  });

  test("AC-3: refuses other values that are not whole numbers above 0", async () => {
    for (const value of ["1.5", "60abc", ""]) await expectRefused(value);
  });
});
