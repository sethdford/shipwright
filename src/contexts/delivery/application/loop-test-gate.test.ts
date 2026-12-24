import { describe, expect, test } from "bun:test";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { LockedTestsResult } from "../acceptance-ports";
import type { LoopOptions } from "../domain/loop-args";
import type { LoopRunState } from "../domain/loop-convergence";
import type { LoopPorts } from "../loop-ports";
import { runLoopTestGate } from "./loop-test-gate";

const OPTS = {
  testCmd: "npm test",
  fastTestCmd: "",
  additionalTestCmds: [],
  lockedTests: ["src/turns.test.ts"],
  lockFile: "/state/acceptance-lock.json",
} as unknown as LoopOptions;
const STATE = { iteration: 1, loopStartCommit: "base" } as LoopRunState;

async function gate(
  locked: Result<LockedTestsResult, AdapterError>,
  opts: Partial<LoopOptions> = {},
) {
  const asked: string[] = [];
  const written: string[] = [];
  const ports = {
    commands: { run: async () => ok({ passed: true, timedOut: false, tail: "suite ok" }) },
    git: {},
    artifacts: {
      write: async (_path: string, text: string) => {
        written.push(text);
        return ok(undefined);
      },
    },
    lockedTests: {
      runLocked: async (root: string, lock: string) => {
        asked.push(`${root} ${lock}`);
        return locked;
      },
    },
  } as unknown as LoopPorts;
  return { asked, written, ...(await runLoopTestGate({ ...OPTS, ...opts }, STATE, "/c", ports)) };
}

describe("the build loop's test gate runs the locked acceptance tests", () => {
  test("a failing one fails the gate although the project's own tests pass", async () => {
    const r = await gate(ok({ passed: false, output: "AC-1: expected 15, got 6" }));
    expect(r.asked).toEqual(["/c /state/acceptance-lock.json"]);
    expect(r.passed).toBe(false);
    expect(r.output).toContain("[NEW FAILURES: src/turns.test.ts] AC-1: expected 15, got 6");
    expect(JSON.parse(r.written[0] ?? "")).toMatchObject([
      { cmd: "npm test", passed: true },
      { cmd: "locked acceptance tests", passed: false },
    ]);
  });

  test("passing ones leave the project's result as it is", async () => {
    const r = await gate(ok({ passed: true, output: "ok" }));
    expect([r.passed, r.output]).toEqual([true, "suite ok"]);
  });

  test("it fails when they could not be run", async () => {
    const r = await gate(err({ kind: "transient", message: "the locked tests timed out" }));
    expect(r.passed).toBe(false);
    expect(r.output).toContain("could not run: the locked tests timed out");
  });

  test("without a lock nothing more is run, and without any test it passes", async () => {
    const r = await gate(err({ kind: "failed", message: "x" }), { lockFile: "", testCmd: "" });
    expect([r.asked, r.passed, r.evidenceJson]).toEqual([[], true, "[]"]);
  });
});
