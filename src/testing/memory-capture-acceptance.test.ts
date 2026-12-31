import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SqliteDurability } from "../adapters/durability/sqlite";
import { DurabilityMemoryCliStore } from "../adapters/state/durability-memory-cli-store";
import { memoryCommand } from "../cli/commands/memory";
import type { MemoryCliPort } from "../contexts/learning";
import { captureIO, commandContext } from "./cli-harness";
import { FakeProcessRunner } from "./fake-process-runner";
import { createTestEnv, type TestEnv } from "./test-env";

let env: TestEnv;
let db: SqliteDurability;
let memory: DurabilityMemoryCliStore;

beforeEach(() => {
  env = createTestEnv();
  db = SqliteDurability.open(join(env.stateDir, "durability.db"));
  const noRemote = { prefix: ["git"], result: { exitCode: 1, stdout: "", stderr: "" } };
  let tick = 0;
  const clock = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
  const agent = {} as MemoryCliPort["agent"];
  const git = new FakeProcessRunner([noRemote]);
  memory = new DurabilityMemoryCliStore(db, git, () => env.root, env.home, agent, clock);
  for (const dir of ["art", "empty"]) mkdirSync(join(env.root, dir));
  writeFileSync(join(env.root, "state.md"), "goal: Add auth\n");
  writeFileSync(join(env.root, "art/error-log.jsonl"), '{"type":"test","error":"boom one"}\n');
});
afterEach(() => {
  db.close();
  env.cleanup();
});

async function capture(state: string, artifacts: string) {
  const io = captureIO();
  const ctx = commandContext(io, undefined, {}, undefined, { memory });
  const code = await memoryCommand.run(["capture", state, artifacts], ctx);
  return { code, out: io.outLines.join("\n"), err: io.errLines.join("\n") };
}
const saved = async () => ({
  repo: await memory.loadRepoMemory(await memory.repoIdentity()),
  global: await memory.loadGlobalMemory(),
});

describe("memory capture with paths that are not there", () => {
  const cases = [
    ["AC-1: refuses a missing state file", "gone-state.md", "art", "gone-state.md"],
    ["AC-1: refuses a folder as the state file", "empty", "art", "empty"],
    ["AC-2: refuses a missing artifacts folder", "state.md", "gone-art", "gone-art"],
    ["AC-2: refuses a file as the artifacts folder", "state.md", "state.md", "state.md"],
  ] as const;
  test.each(cases)("%s", async (_title, state, artifacts, named) => {
    expect((await capture("state.md", "art")).code).toBe(0);
    const before = await saved();
    const got = await capture(state, artifacts);
    expect(got.code).not.toBe(0);
    expect(got.err).toContain(named);
    expect(got.out).not.toContain("Captured");
    expect(await saved()).toEqual(before);
  });

  test("AC-3: after a refusal, a capture with both present learns as before", async () => {
    expect((await capture("/nofile", "/nodir")).code).not.toBe(0);
    const empty = await capture("state.md", "empty");
    expect(empty).toMatchObject({ code: 0, out: "✓ Captured pipeline learnings (0 patterns)" });
    const full = await capture("state.md", "art");
    expect(full).toMatchObject({ code: 0, out: "✓ Captured pipeline learnings (1 patterns)" });
    expect((await saved()).repo.failures.map((f) => f.pattern)).toEqual(["boom one"]);
  });
});
