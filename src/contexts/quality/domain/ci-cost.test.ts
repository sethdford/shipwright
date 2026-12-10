import { describe, expect, test } from "bun:test";
import {
  type CostLedgerEntry,
  DEFAULT_EVAL_CAPS,
  effectiveEntries,
  isoWeekStartMs,
  makeReservedEntry,
  reconcileCostEntry,
  reserveInvocationBudget,
  sumRunSpend,
  sumWeekSpend,
} from "./ci-cost";

const WED = Date.parse("2026-10-14T15:30:00Z"); // ISO week started Monday 2026-10-12T00:00:00Z
const MON = Date.parse("2026-10-12T00:00:00Z");

describe("ci-cost budget reservation and reconciliation", () => {
  test("computes Monday 00:00 UTC as ISO week start", () => {
    expect(isoWeekStartMs(WED)).toBe(MON);
    expect(isoWeekStartMs(Date.parse("2026-10-18T23:59:59Z"))).toBe(MON); // Sunday
    expect(isoWeekStartMs(Date.parse("2026-10-19T00:00:00Z"))).toBe(
      Date.parse("2026-10-19T00:00:00Z"),
    );
  });

  test("final entry supersedes reserved entry and returns unused spend to pool", () => {
    const res = makeReservedEntry("inv-1", "run-1", 10, WED - 5000, "p1");
    const fin = reconcileCostEntry(
      res,
      {
        invocationId: "inv-1",
        costUsd: 1.25,
        inputTokens: 1000,
        outputTokens: 200,
        cacheReadTokens: 400,
        cacheCreationTokens: 100,
        durationMs: 3200,
      },
      WED,
    );
    expect(effectiveEntries([res, fin])).toHaveLength(1);
    expect(sumRunSpend([res, fin], "run-1")).toBeCloseTo(1.25);
    expect(sumWeekSpend([res, fin], WED)).toBeCloseTo(1.25);
  });

  test("fails closed when actual usage is missing (keeps reservation)", () => {
    const res = makeReservedEntry("inv-2", "run-1", 5, WED - 1000);
    const fin = reconcileCostEntry(res, null, WED);
    expect(fin.status).toBe("reserved");
    expect(fin.costUsd).toBe(5);
  });

  test("enforces run cap, ISO week cap, and fail-closed on unreadable ledger", () => {
    const unreadable = reserveInvocationBudget([], false, "run-1", WED, DEFAULT_EVAL_CAPS);
    expect(unreadable.allowed).toBe(false);
    expect(unreadable.reason).toContain("unreadable");

    const priorRun: CostLedgerEntry = {
      invocationId: "old-1",
      runId: "run-0",
      atMs: MON + 1000,
      status: "final",
      costUsd: 90,
    };
    const cappedByWeek = reserveInvocationBudget([priorRun], true, "run-1", WED, DEFAULT_EVAL_CAPS);
    expect(cappedByWeek.allowed).toBe(true);
    expect(cappedByWeek.reservedUsd).toBe(10); // min(runCap=25, weekRem=10)

    const exhausted: CostLedgerEntry = {
      invocationId: "old-2",
      runId: "run-1",
      atMs: WED - 500,
      status: "final",
      costUsd: 10,
    };
    const blocked = reserveInvocationBudget(
      [priorRun, exhausted],
      true,
      "run-1",
      WED,
      DEFAULT_EVAL_CAPS,
    );
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toContain("ISO week cap");
  });
});
