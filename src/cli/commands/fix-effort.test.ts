import { describe, expect, test } from "bun:test";
import type { FixPort } from "../../contexts/orchestration";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { fixCommand } from "./fix";

/** Runs `fix "x" --repos /repos/api` plus `extra`, recording everything it would change. */
async function fix(...extra: string[]) {
  const touched: string[] = [];
  const port: FixPort = {
    homeDir: () => "/home/u",
    fixDir: () => "/home/u/.shipwright",
    readTextFile: () => null,
    dirExists: () => true,
    isGitRepo: () => true,
    listSessionStateFiles: () => [],
    ensureDir: () => {},
    writeStateFile: () => void touched.push("state"),
    writeRepoLog: () => void touched.push("log"),
    runRepoPipeline: async () => {
      touched.push("pipeline");
      return { ok: true, logOutput: "", durationSecs: 1 };
    },
    emitEventLine: async () => void touched.push("event"),
    nowIso: () => "2026-01-01T00:00:00Z",
    nowEpoch: () => 1700000000,
  };
  const io = captureIO();
  const ctx = commandContext(io, undefined, {}, undefined, { fix: port });
  const code = await fixCommand.run(["x", "--repos", "/repos/api", ...extra], ctx);
  return { code, touched, text: [...io.outLines, ...io.errLines].join("\n") };
}

describe("fix --effort", () => {
  test("AC-1: a dry run refuses an unknown effort, naming it and the allowed ones", async () => {
    for (const bad of ["huge", "max"]) {
      const r = await fix("--effort", bad, "--dry-run");
      expect(r.code).not.toBe(0);
      for (const word of [bad, "low", "medium", "high", "xhigh"]) {
        expect(r.text).toMatch(new RegExp(`\\b${word}\\b`));
      }
    }
  });

  test("AC-2: a refused effort touches no repository on a real run", async () => {
    for (const bad of ["huge", "max"]) {
      const r = await fix("--effort", bad);
      expect(r.code).not.toBe(0);
      expect(r.touched).toEqual([]);
    }
  });

  test("AC-3: --effort without a value is refused", async () => {
    for (const extra of [["--effort"], ["--effort", ""], ["--effort", "--dry-run"]]) {
      const r = await fix(...extra);
      expect(r.code).not.toBe(0);
      expect(r.touched).toEqual([]);
    }
  });

  test("AC-4: accepted efforts and no effort still run, unlike an unknown one", async () => {
    const levels = ["low", "medium", "high", "xhigh"].map((level) => ["--effort", level]);
    for (const extra of [[], ...levels]) {
      const r = await fix(...extra);
      expect(r.code).toBe(0);
      expect(r.touched).toContain("pipeline");
    }
    expect((await fix("--effort", "lowest")).code).not.toBe(0);
  });
});
