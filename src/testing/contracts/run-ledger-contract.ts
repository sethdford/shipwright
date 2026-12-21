import { describe, expect, test } from "bun:test";
import type { LedgerScope, RunIndexPort, RunLedgerPort } from "../../contexts/observability";
import type { FenceToken } from "../../shared/kernel/durability";

export interface RunLedgerHarness {
  readonly ledger: RunLedgerPort;
  readonly index: RunIndexPort;
  readonly expectedScope: LedgerScope;
  /** Acquires a valid live fence token bound to `runId`. */
  acquireFence(runId: string): Promise<FenceToken>;
  cleanup?: () => Promise<void> | void;
}

const VALID_ARGS_HASH = "a".repeat(64);
const STARTED_DATA = {
  repo: "sethdford/shipwright",
  issue: 42,
  template: "fast",
  machine: "ci-runner",
  mode: "M2",
  policyVersions: { routing: "routing-v1", classifier: "failure-v1", progress: "progress-v1" },
};

const SAMPLE_ENTRIES = [
  { type: "run_started" as const, at: "2026-10-16T10:00:00.000Z", data: STARTED_DATA },
  {
    type: "tool_call" as const,
    at: "2026-10-16T10:01:00.000Z",
    data: { tool: "bun_test", argsHash: VALID_ARGS_HASH, ok: true },
  },
  {
    type: "outcome" as const,
    at: "2026-10-16T10:05:00.000Z",
    data: { status: "succeeded", prNumber: 123 },
  },
];

async function verifyAppendAndScopedRead(factory: () => Promise<RunLedgerHarness>): Promise<void> {
  const h = await factory();
  try {
    const fence = await h.acquireFence("run-50695425635");
    for (const entry of SAMPLE_ENTRIES) {
      expect((await h.ledger.append(fence, entry)).ok).toBe(true);
    }
    const readAll = await h.ledger.read("run-50695425635");
    expect(readAll.ok).toBe(true);
    if (!readAll.ok) return;
    expect(readAll.value.scope).toBe(h.expectedScope);
    expect(readAll.value.entries.map((e) => e.type)).toEqual([
      "run_started",
      "tool_call",
      "outcome",
    ]);
    const [first, second] = readAll.value.entries;
    expect(first && second && first.seq < second.seq).toBe(true);
    const after1 = await h.ledger.read("run-50695425635", first?.seq ?? 0);
    expect(after1.ok && after1.value.entries.length === 2).toBe(true);
  } finally {
    await h.cleanup?.();
  }
}

async function verifyValidationAndFence(factory: () => Promise<RunLedgerHarness>): Promise<void> {
  const h = await factory();
  try {
    for (const badId of ["../x", "a/b", "", ".."]) {
      expect((await h.ledger.read(badId)).ok).toBe(false);
    }
    const staleFence: FenceToken = { workId: "run-bad", epoch: 0 };
    expect(
      (
        await h.ledger.append(staleFence, {
          type: "outcome",
          at: "2026-10-16T10:00:00.000Z",
          data: { status: "failed" },
        })
      ).ok,
    ).toBe(false);
    const live = await h.acquireFence("run-tool-check");
    expect(
      (
        await h.ledger.append(live, {
          type: "tool_call",
          at: "2026-10-16T10:00:00.000Z",
          data: { tool: "gh", args: ["--secret"], argsHash: VALID_ARGS_HASH, ok: true },
        })
      ).ok,
    ).toBe(false);
  } finally {
    await h.cleanup?.();
  }
}

async function verifyRunIndexFilter(factory: () => Promise<RunLedgerHarness>): Promise<void> {
  const h = await factory();
  try {
    const f1 = await h.acquireFence("run-101");
    const f2 = await h.acquireFence("run-102");
    await h.ledger.append(f1, {
      type: "run_started",
      at: "2026-10-15T08:00:00.000Z",
      data: { repo: "sethdford/shipwright", issue: 101, template: "fast", mode: "M2" },
    });
    await h.ledger.append(f2, {
      type: "run_started",
      at: "2026-10-16T08:00:00.000Z",
      data: { repo: "sethdford/shipwright", issue: 102, template: "standard", mode: "M1" },
    });
    const byIssue = await h.index.listRuns({ issue: 101 });
    expect(byIssue.ok && byIssue.value.map((r) => r.runId).join(",") === "run-101").toBe(true);
    const bySince = await h.index.listRuns({ since: "2026-10-16T00:00:00.000Z" });
    expect(bySince.ok && bySince.value.map((r) => r.runId).join(",") === "run-102").toBe(true);
  } finally {
    await h.cleanup?.();
  }
}

/** Shared W2-08 Run Ledger contract test suite (#8596). */
export function runLedgerContract(name: string, factory: () => Promise<RunLedgerHarness>): void {
  describe(`RunLedger contract (${name})`, () => {
    test("appends typed journal entries in seq order and returns explicit scope on read", () =>
      verifyAppendAndScopedRead(factory));
    test("rejects traversal runIds on read and invalid fences/raw tool args on append (A2)", () =>
      verifyValidationAndFence(factory));
    test("RunIndex.listRuns filters by issue and since without mutating state", () =>
      verifyRunIndexFilter(factory));
  });
}
