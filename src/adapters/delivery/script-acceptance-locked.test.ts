import { describe, expect, test } from "bun:test";
import type { ProcessRequest, ProcessResult, ProcessRunner } from "../../shared/kernel/ports";
import { ScriptAcceptance } from "./script-acceptance";

function runner(result: Partial<ProcessResult> | Error) {
  const seen: ProcessRequest[] = [];
  const r: ProcessRunner = {
    run: async (req) => {
      seen.push(req);
      if (result instanceof Error) throw result;
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, ...result };
    },
  };
  return { r, seen };
}

const port = (r: ProcessRunner) => new ScriptAcceptance(r, { PATH: "/bin" }, "/sw/scripts/lib");

describe("ScriptAcceptance.runLocked: the locked tests in another checkout", () => {
  test("runs verify-green on the lock in that checkout, as an argv", async () => {
    const { r, seen } = runner({ exitCode: 0, stdout: "✓ pass\n" });
    expect(await port(r).runLocked("/clone", "/repo/lock.json", 60_000)).toEqual({
      ok: true,
      value: { passed: true, output: "✓ pass" },
    });
    expect(seen[0]?.argv).toEqual([
      "bun",
      "/sw/src/cli.ts",
      "acceptance",
      "verify-green",
      "--lock",
      "/repo/lock.json",
      "--root",
      "/clone",
      "--timeout",
      "60",
    ]);
    expect(seen[0]?.cwd).toBe("/clone");
  });

  test("exit 1 means a locked test failed; a timeout or anything else is no answer", async () => {
    expect(
      await port(runner({ exitCode: 1, stdout: "AC-1 failed" }).r).runLocked("/c", "/l", 1000),
    ).toEqual({
      ok: true,
      value: { passed: false, output: "AC-1 failed" },
    });
    expect((await port(runner({ timedOut: true }).r).runLocked("/c", "/l", 1000)).ok).toBe(false);
    expect((await port(runner({ exitCode: 2 }).r).runLocked("/c", "/l", 1000)).ok).toBe(false);
    expect((await port(runner(new Error("no bun")).r).runLocked("/c", "/l", 1000)).ok).toBe(false);
  });
});
