import { describe, expect, test } from "bun:test";
import {
  filterRunSummaries,
  isLedgerEntryType,
  summarizeRun,
  validateRunId,
  validateSince,
} from "./ledger";

describe("Run Ledger domain (W2-08)", () => {
  test("validateRunId accepts valid run IDs and rejects traversal or invalid syntax", () => {
    expect(validateRunId("50695425635-1").ok).toBe(true);
    expect(validateRunId("run_abc.42").ok).toBe(true);
    for (const bad of ["", "../x", "a/b", "a\\b", "..", "run with space", "-leading-dash"]) {
      expect(validateRunId(bad).ok).toBe(false);
    }
  });

  test.each([
    ["2026-01-01", true],
    ["2026-01-01T00:00Z", true],
    ["2026-01-01T00:00:00.123Z", true],
    ["2026-10-16T07:00:00-05:00", true],
    ["2026-10-16T08:00:00-05", true],
    ["2026-10-16T08:00:00,5+0530", true],
    ["notadate", false],
    ["2026-02-30", false],
    ["0001-01-01T00:00:00Z", true],
    ["0000-02-29", true],
    ["0001-02-29", false],
    ["2026-1-1", false],
    ["2026-01-01 10:00", false],
    ["2026-01-01T", false],
    ["2026-01-01Tnoon", false],
    ["2026-01-01T24:00Z", false],
    ["2026-01-01T00:00ZT", false],
  ])("validateSince(%s) ok is %p", (value, ok) => {
    expect(validateSince(value).ok).toBe(ok);
  });

  test("an hours-only offset on the start time does not drop a later run", () => {
    const run = summarizeRun("run-later", "local", [
      {
        runId: "run-later",
        seq: 1,
        type: "run_started",
        at: "2026-10-16T08:00:00-05",
        data: {},
      },
    ]);
    expect(filterRunSummaries([run], { since: "2026-10-16T07:00:00-05:00" })).toEqual([run]);
  });

  test("isLedgerEntryType matches only canonical W2-08 types", () => {
    expect(isLedgerEntryType("run_started")).toBe(true);
    expect(isLedgerEntryType("tool_call")).toBe(true);
    expect(isLedgerEntryType("outcome")).toBe(true);
    expect(isLedgerEntryType("arbitrary_noise")).toBe(false);
  });

  test("summarizeRun and filterRunSummaries index by issue and since", () => {
    const r1 = summarizeRun("run-1", "shared", [
      {
        runId: "run-1",
        seq: 1,
        type: "run_started",
        at: "2026-10-15T10:00:00.000Z",
        data: { repo: "sethdford/shipwright", issue: 42, template: "fast", mode: "M2" },
      },
      {
        runId: "run-1",
        seq: 2,
        type: "outcome",
        at: "2026-10-15T10:15:00.000Z",
        data: { status: "succeeded" },
      },
    ]);
    const r2 = summarizeRun("run-2", "shared", [
      {
        runId: "run-2",
        seq: 1,
        type: "run_started",
        at: "2026-10-16T10:00:00.000Z",
        data: { repo: "sethdford/shipwright", issue: 99, template: "standard", mode: "M1" },
      },
    ]);
    expect(r1.outcomeStatus).toBe("succeeded");
    expect(r1.date).toBe("2026-10-15");
    expect(filterRunSummaries([r1, r2], { issue: 42 }).map((r) => r.runId)).toEqual(["run-1"]);
    expect(
      filterRunSummaries([r1, r2], { since: "2026-10-16T00:00:00.000Z" }).map((r) => r.runId),
    ).toEqual(["run-2"]);
  });
});
