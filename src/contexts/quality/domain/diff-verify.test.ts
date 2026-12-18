import { describe, expect, test } from "bun:test";
import { compareProbeRuns, normalizeOutput, parseDiffVerifyArgs } from "./diff-verify";

describe("diff-verify domain", () => {
  test("parses flags and probe argv", () => {
    expect(
      parseDiffVerifyArgs([
        "--base",
        "origin/main",
        "--ignore-whitespace",
        "--ignore-json-keys",
        "ts,id",
        "--",
        "bun",
        "run",
        "probe.ts",
      ]),
    ).toMatchObject({
      baseRef: "origin/main",
      ignoreWhitespace: true,
      ignoreJsonKeys: ["ts", "id"],
      probeCmd: ["bun", "run", "probe.ts"],
    });
  });

  test("canonicalizes JSON stripping volatile keys so equivalent refactors pass", () => {
    const opts = { ignoreWhitespace: false, ignoreJsonKeys: ["ts"], maxSlowdownPct: 200 };
    const a = normalizeOutput('{"b":2,"ts":"2026-01-01","a":1}', opts);
    const b = normalizeOutput('{"a":1,"b":2,"ts":"2026-12-18"}', opts);
    expect(a).toBe(b);

    const eq = compareProbeRuns(
      { exitCode: 0, stdout: '{"a":1,"ts":"old"}', stderr: "", durationMs: 20, timedOut: false },
      { exitCode: 0, stdout: '{"ts":"new","a":1}', stderr: "", durationMs: 22, timedOut: false },
      {
        generatedAt: "2026-12-18T12:00:00Z",
        baseRef: "HEAD",
        probeCmd: ["node", "x.js"],
        options: opts,
      },
    );
    expect(eq.verdict).toBe("equivalent");
    expect(eq.differences).toHaveLength(0);
  });

  test("flags behavioral change and exit-code regression accurately", () => {
    const opts = { ignoreWhitespace: false, ignoreJsonKeys: [], maxSlowdownPct: 200 };
    const changed = compareProbeRuns(
      { exitCode: 0, stdout: "ok: 100", stderr: "", durationMs: 10, timedOut: false },
      { exitCode: 0, stdout: "ok: 90", stderr: "", durationMs: 11, timedOut: false },
      { generatedAt: "2026-12-18T12:00:00Z", baseRef: "HEAD", probeCmd: ["probe"], options: opts },
    );
    expect(changed.verdict).toBe("behavioral_change");
    expect(changed.stdoutChanged).toBe(true);

    const regressed = compareProbeRuns(
      { exitCode: 0, stdout: "ok", stderr: "", durationMs: 10, timedOut: false },
      { exitCode: 1, stdout: "", stderr: "boom", durationMs: 12, timedOut: false },
      { generatedAt: "2026-12-18T12:00:00Z", baseRef: "HEAD", probeCmd: ["probe"], options: opts },
    );
    expect(regressed.verdict).toBe("regression");
    expect(regressed.exitCodeChanged).toBe(true);
  });
});
