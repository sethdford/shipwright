import { describe, expect, test } from "bun:test";
import {
  emptyRepoMemory,
  type MemoryCliPort,
  type RepoMemorySnapshot,
} from "../../contexts/learning";
import { ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { memoryCommand } from "./memory";

function setup(metrics: Record<string, string>) {
  let repo: RepoMemorySnapshot = {
    ...emptyRepoMemory("abc123456789", "test-org/test-repo"),
    metrics,
  };
  const memory = {
    repoIdentity: async () => ({ repoHash: repo.repo_hash, repoName: repo.repo_name }),
    loadRepoMemory: async () => repo,
    saveRepoMemory: async (next: RepoMemorySnapshot) => {
      repo = next;
      return ok(undefined);
    },
    loadGlobalMemory: async () => ({ common_patterns: [] }),
    listFactoryLessons: async () => [],
    now: () => new Date("2026-03-01T12:00:00Z"),
  } as unknown as MemoryCliPort;
  return async (...args: string[]) => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { memory });
    const code = await memoryCommand.run(args, ctx);
    return { code, out: io.outLines.join("\n"), all: [...io.outLines, ...io.errLines].join("\n") };
  };
}

async function expectRefused(run: ReturnType<typeof setup>, value: string, kept: string) {
  const got = await run("metric", "speed", value);
  expect({ value, refused: got.code !== 0 }).toEqual({ value, refused: true });
  expect(got.all).toContain(value);
  expect(got.all).not.toContain("Updated metric");
  expect((await run("get", "speed")).out.trim()).toBe(kept);
}

describe("memory metric", () => {
  test("AC-1: refuses a value that is no number, names it and keeps the baseline", async () => {
    const earlier: Record<string, string>[] = [{ speed: "7" }, { speed: "3.25" }, {}];
    for (const metrics of earlier) {
      const run = setup({ ...metrics });
      for (const value of ["abc", "12abc"]) await expectRefused(run, value, metrics.speed ?? "");
    }
  });

  test("AC-2: saves 12 and 1.5 as before, and a later non-number does not replace them", async () => {
    const run = setup({});
    for (const value of ["12", "1.5"]) {
      const got = await run("metric", "speed", value);
      expect(got.code).toBe(0);
      expect(got.out).toContain(`Updated metric speed=${value}`);
      expect((await run("get", "speed")).out.trim()).toBe(value);
      await expectRefused(run, "abc", value);
    }
  });
});
