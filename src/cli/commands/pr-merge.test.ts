import { expect, test } from "bun:test";
import type { PrInfo, PrLifecyclePort } from "../../contexts/integrations";
import type { JournalEntry } from "../../shared/kernel/durability";
import { err, ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { prCommand } from "./pr";

const HEAD = "abcdef1234567890";
const mark = (run: string) => `<!-- shipwright-idempotency-key: pipeline:${run}:pr:feat/x -->`;
const PR: PrInfo = {
  ...{ number: 42, title: "Round prices", body: `Rounds up\n${mark("r1")}`, state: "OPEN" },
  ...{ headRefName: "feat/x", baseRefName: "main", headRefOid: HEAD, mergeStateStatus: "CLEAN" },
  // What GitHub shows for a check run: a conclusion and no state.
  ...{ reviewDecision: "", statusCheckRollup: [{ conclusion: "SUCCESS" }], reviews: [] },
  ...{ createdAt: "2026-01-19T00:00:00Z", updatedAt: "2026-01-19T00:00:00Z", commits: [] },
};
const verdict = (more: object, at = "2026-01-19T01:00:00Z"): JournalEntry => ({
  ...{ runId: "r1", seq: 1, at, type: "pipeline.merge_verdict" },
  data: { pr: 42, headSha: HEAD, allowed: true, reasons: [], ...more },
});

/** `pr merge 42` with this pull request and these journals. */
async function merge(more: Partial<PrInfo>, journals: Record<string, readonly JournalEntry[]>) {
  const merged: [number, string][] = [];
  const failed = async () => err({ kind: "failed" as const, message: "not used" });
  const pr: PrLifecyclePort = {
    agent: { decide: async () => Promise.reject(new Error("not used")) },
    nowMs: () => 0,
    readConfig: () => ({ autoMergeEnabled: true, staleDays: 14 }),
    getPrInfo: async () => ok({ ...PR, ...more }),
    getPrDiff: failed,
    readRunJournal: async (run) => journals[run] ?? [],
    listOpenAuthoredPrs: failed,
    commentOnPr: failed,
    mergePrSquash: async (n, sha) => {
      merged.push([n, sha]);
      return ok(undefined);
    },
    closePr: failed,
    commentOnIssue: failed,
    emitEvent: async () => {},
  };
  const io = captureIO();
  const code = await prCommand.run(
    ["merge", "42"],
    commandContext(io, undefined, {}, undefined, { pr }),
  );
  return { code, merged, said: io.errLines.join("\n") };
}

test("pr merge merges exactly the commit that the pipeline's rule allowed", async () => {
  const res = await merge({}, { r1: [verdict({})] });
  expect(res).toMatchObject({ code: 0, merged: [[42, HEAD]] });
  const escaped = await merge({ body: mark("a\\:b") }, { "a:b": [verdict({})] });
  expect(escaped.merged).toHaveLength(1);
});

test("pr merge refuses what the rule refused, and says why", async () => {
  const no = verdict(
    { allowed: false, reasons: ["it changes a workflow"] },
    "2026-01-19T02:00:00Z",
  );
  const res = await merge({}, { r1: [no, verdict({})] });
  expect(res).toMatchObject({ code: 1, merged: [] });
  expect(res.said).toContain("it changes a workflow");
});

test("pr merge refuses a commit that no run judged", async () => {
  const cases: [Partial<PrInfo>, JournalEntry[]][] = [
    [{}, []],
    [{}, [verdict({ headSha: "0000000" })]],
    [{}, [verdict({ pr: 41 })]],
    [{}, [verdict({ allowed: "true" })]],
    [{}, [{ ...verdict({}), type: "note" }]],
    [{ headRefOid: "" }, [verdict({ headSha: "" })]],
    [{ body: "No mark" }, [verdict({})]],
  ];
  for (const [more, entries] of cases) {
    const res = await merge(more, { r1: entries });
    expect(res).toMatchObject({ code: 1, merged: [] });
    expect(res.said).toContain("waits for a person");
  }
});

test("pr merge refuses an allowed commit that is not green or conflicts now", async () => {
  const cases: Partial<PrInfo>[] = [
    { statusCheckRollup: [] },
    { statusCheckRollup: [{ conclusion: "TIMED_OUT" }] },
    { statusCheckRollup: [{ conclusion: "SUCCESS" }, { conclusion: "" }] },
    { mergeStateStatus: "DIRTY" },
    { reviews: [{ state: "CHANGES_REQUESTED" }] },
  ];
  for (const more of cases) {
    expect(await merge(more, { r1: [verdict({})] })).toMatchObject({ code: 1, merged: [] });
  }
});
