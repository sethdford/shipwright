import { describe, expect, test } from "bun:test";
import { emptyRepoMemory, type MemoryCliPort } from "../../contexts/learning";
import { ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { memoryCommand } from "./memory";

/** A memory with one failure `p`: 2 fixes applied, 1 resolved. */
function setup() {
  const counts = { times_fix_applied: 2, times_fix_resolved: 1, fix_effectiveness_rate: 50 };
  const seen = { seen_count: 1, last_seen: "", weight: 1, timestamp: 0 };
  const p = { pattern: "p", stage: "build", category: "general", ...seen, ...counts };
  let repo = { ...emptyRepoMemory("abc123456789", "test-org/test-repo"), failures: [p] };
  const before = structuredClone(repo);
  const memory = {
    repoIdentity: async () => ({ repoHash: repo.repo_hash, repoName: repo.repo_name }),
    loadRepoMemory: async () => repo,
    saveRepoMemory: async (next: typeof repo) => {
      repo = next;
      return ok(undefined);
    },
    now: () => new Date("2026-03-01T12:00:00Z"),
  } as unknown as MemoryCliPort;
  const run = async (...args: string[]) => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { memory });
    const code = await memoryCommand.run(["fix-outcome", ...args], ctx);
    return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
  };
  return { run, unchanged: () => Bun.deepEquals(repo, before), failure: () => repo.failures[0] };
}

const missing = [
  [["p", "true"], "resolved"],
  [["p", "false"], "resolved"],
  [["p"], "applied"],
] as const;
const unknown = [
  [["p", "maybe", "true"], "maybe"],
  [["p", "true", "yes"], "yes"],
  [["p", "TRUE", "false"], "TRUE"],
] as const;
const refused = [...missing, ...unknown].map(([args]) => args);

describe("memory fix-outcome arguments", () => {
  for (const [id, title, cases] of [
    ["AC-1", "says what is missing", missing],
    ["AC-2", "names the unknown value", unknown],
  ] as const) {
    test(`${id}: exits non-zero and ${title}`, async () => {
      for (const [args, word] of cases) {
        const got = await setup().run(...args);
        expect({ args, refused: got.code !== 0 }).toEqual({ args, refused: true });
        expect(got.err).toContain(word);
      }
    });
  }

  test("AC-3: a refused call changes nothing", async () => {
    for (const args of refused) {
      const memory = setup();
      const got = await memory.run(...args);
      expect({ args, unchanged: memory.unchanged() }).toEqual({ args, unchanged: true });
      expect(got.out).not.toContain("Recorded fix outcome");
    }
  });

  test("AC-4: valid calls record as before, and refused ones do not count", async () => {
    const memory = setup();
    for (const args of refused) await memory.run(...args);
    const got = await memory.run("p", "true", "false");
    expect(got.code).toBe(0);
    expect(got.out).toContain("Recorded fix outcome for p");
    expect(memory.failure()).toMatchObject({
      times_fix_applied: 3,
      times_fix_resolved: 1,
      fix_effectiveness_rate: 33,
    });
    expect((await memory.run("p", "false", "true")).code).toBe(0);
    expect(memory.failure()).toMatchObject({
      times_fix_applied: 3,
      times_fix_resolved: 2,
      fix_effectiveness_rate: 67,
    });
  });
});
