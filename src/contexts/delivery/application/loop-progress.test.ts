import { describe, expect, test } from "bun:test";
import type { FenceToken } from "../../../shared/kernel/durability";
import { ok } from "../../../shared/kernel/result";
import type { LoopOptions } from "../domain/loop-args";
import type { IterationSnapshot } from "../domain/progress";
import type { LoopPorts } from "../loop-ports";
import { journalTestGateAndProgress } from "./loop-progress";

interface Round {
  readonly failing?: readonly string[];
  readonly output?: string;
}

/** Plays red rounds of a build loop; tells why each one would stop it, and what was written down. */
async function play(rounds: readonly Round[]) {
  const rows: { type: string; data: Record<string, unknown> }[] = [];
  const append = async (_fence: FenceToken, row: (typeof rows)[number]) => {
    rows.push(row);
    return ok(undefined);
  };
  const ports = { now: () => 0, durability: { journal: { append } } } as unknown as LoopPorts;
  const history: IterationSnapshot[] = [];
  const stops: (string | null)[] = [];
  for (const [i, { failing = [], output = "" }] of rounds.entries()) {
    const verdict = { verdict: failing.length > 0 ? "new-failures" : "fail-closed" };
    const { stalledReason } = await journalTestGateAndProgress(
      { testCmd: "bun test" } as LoopOptions,
      history,
      {
        iteration: i + 1,
        insertions: 10 * (i + 1),
        totalCommits: 0,
        completedSignal: false,
        gate: { passed: false, output, verdict, failing },
      },
      {} as FenceToken,
      ports,
    );
    stops.push(stalledReason);
  }
  return { stops, gates: rows.filter((r) => r.type === "loop.test_gate").map((r) => r.data) };
}

describe("when the build loop calls itself stalled", () => {
  test("not while each round leaves fewer tests failing", async () => {
    const names = ["a", "b", "c", "d", "e"].map((n) => `src/calc.test.ts > handles case ${n}`);
    const rounds = names.map((_, i) => ({ failing: names.slice(i), output: "bun test v1.4.5" }));
    expect((await play(rounds)).stops).toEqual([null, null, null, null, null]);
  });

  test("after three rounds with the same failing tests", async () => {
    const { stops } = await play(Array(3).fill({ failing: ["a.test.ts > adds"] }));
    expect(stops).toEqual([null, null, "same error for 3 iterations"]);
  });

  test("not for the test runner's own first line, when the error below it changes", async () => {
    const say = (error: string) => ({ output: `bun test v1.4.5\n\nerror: ${error}` });
    const { stops } = await play([say("no module x"), say("x is no function"), say("got 5")]);
    expect(stops).toEqual([null, null, null]);
  });

  test("and it writes down how much failed and why", async () => {
    const { gates } = await play([{ failing: ["a.test.ts > adds"] }, { output: "error: boom" }]);
    expect(gates).toEqual([
      {
        iteration: 1,
        passed: false,
        verdict: "new-failures",
        insertions: 10,
        failing: 1,
        error: "failing: a.test.ts > adds",
      },
      {
        iteration: 2,
        passed: false,
        verdict: "fail-closed",
        insertions: 20,
        failing: 0,
        error: "error: boom",
      },
    ]);
  });
});
