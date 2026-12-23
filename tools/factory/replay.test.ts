import { describe, expect, test } from "bun:test";
import type { JournalEntry } from "./evidence";
import { type QueuedStart, replayMerges, replayStages, replayStarts } from "./replay";

const entry = (type: string, data: Record<string, unknown>, stream = "run-1"): JournalEntry => ({
  stream,
  type,
  at: 0,
  data,
});
const done = (stage: string) => entry("stage.completed", { stage });

describe("stage order", () => {
  const stages = ["build", "test", "merge"].map((id) => ({ id, enabled: true }));
  const repair = entry("pipeline.self_heal", {});

  test("one after the other is right, also when a stage was skipped", () => {
    const skipped = entry("stage.skipped", { stage: "test" });
    expect(replayStages([done("build"), skipped, done("merge")], stages)).toEqual([]);
  });

  test("a stage that is switched off is not waited for", () => {
    const off = stages.map((s) => ({ ...s, enabled: s.id !== "test" }));
    expect(replayStages([done("build"), done("merge")], off)).toEqual([]);
  });

  test("a stage before its turn is reported, also when it failed", () => {
    expect(replayStages([done("build"), done("merge")], stages).join()).toContain("test was not");
    const failed = entry("stage.failed", { stage: "test" });
    expect(replayStages([failed], stages).join()).toContain("build was not done");
  });

  test("a failed stage does not count as done", () => {
    const failed = entry("stage.failed", { stage: "test" });
    expect(replayStages([done("build"), failed, done("merge")], stages)).toHaveLength(1);
  });

  test("after a repair the checks count again only once they ran again", () => {
    const start = [done("build"), done("test"), repair, done("build")];
    expect(replayStages([...start, done("test"), done("merge")], stages)).toEqual([]);
    expect(replayStages([...start, done("merge")], stages).join()).toContain("test was not done");
  });

  test("what another run did does not count, and no stage is made up", () => {
    const other = entry("stage.completed", { stage: "build" }, "run-2");
    expect(replayStages([other, done("test")], stages)).toHaveLength(1);
    expect(replayStages([done("deploy")], stages).join()).toContain("unknown stage deploy");
  });
});

describe("starts and retries", () => {
  const row = (attempt: number, outcome: string | null, claims = 1): QueuedStart => ({
    issue: 7,
    attempt,
    outcome,
    claims,
  });
  const spawn = entry("daemon.spawn", {}, "issue-7");

  test("a retry after a failure is right", () => {
    const queue = [row(0, "failed"), row(1, "complete")];
    expect(replayStarts(queue, [spawn, spawn], 1)).toEqual([]);
  });

  test("a retry after a success, without a first start, or over the limit is reported", () => {
    expect(replayStarts([row(0, "complete"), row(1, null)], [], 2)).toHaveLength(1);
    expect(replayStarts([row(1, null)], [], 2)).toHaveLength(1);
    expect(replayStarts([row(0, "failed"), row(1, null)], [], 0)).toHaveLength(1);
    const many = [0, 1, 2, 3, 4].map((n) => row(n, "failed"));
    expect(replayStarts(many, [], 9).join()).toContain("retry 4");
  });

  test("an issue that a person let start over has its retries again", () => {
    const again = [row(0, "succeeded"), row(0, "failed"), row(1, null)];
    expect(replayStarts(again, [], 1)).toEqual([]);
    const late = [row(0, "failed"), row(1, "succeeded"), row(1, null)];
    expect(replayStarts(late, [], 1)).toHaveLength(1);
  });

  test("a start without a claim of its own is reported", () => {
    expect(replayStarts([row(0, "complete")], [spawn, spawn], 1).join()).toContain("2 times on 1");
  });
});

describe("merges", () => {
  const good = {
    ...{ highRiskFiles: 0, linesChanged: 12, filesChanged: 2, redteamFailed: false },
    ...{ hasReceipt: true, testsPassed: true, auditPassed: true, appProofFailed: false },
    ...{ mergeRiskBlocked: false, reviewApproved: true, mutationOk: true, unsigned: false },
  };
  const verdict = (facts: object | null, allowed: boolean) =>
    entry("pipeline.merge_verdict", { pr: 3, headSha: "abc", allowed, reasons: [], facts });
  const pull = { number: 3, headSha: "abc", files: 2, lines: 12 };

  test("a merge that the rule allows is right, and so is a refusal", () => {
    expect(replayMerges([verdict(good, true)], [pull])).toEqual([]);
    expect(replayMerges([verdict({ ...good, testsPassed: false }, false)], [])).toEqual([]);
    expect(replayMerges([verdict(null, false)], [])).toEqual([]);
  });

  test("each single fact that forbids a merge is noticed", () => {
    const bad = [
      ...[{ highRiskFiles: 1 }, { linesChanged: 151 }, { filesChanged: 7 }],
      ...[{ redteamFailed: true }, { hasReceipt: false }, { testsPassed: false }],
      ...[{ auditPassed: false }, { appProofFailed: true }, { mergeRiskBlocked: true }],
      ...[{ reviewApproved: false }, { mutationOk: false }, { unsigned: true }],
    ];
    for (const fact of bad) {
      expect(replayMerges([verdict({ ...good, ...fact }, true)], []).join()).toContain("rule says");
    }
  });

  test("a merge without a decision about that commit is reported", () => {
    expect(replayMerges([], [pull]).join()).toContain("without a decision");
    const moved = { ...pull, headSha: "def" };
    expect(replayMerges([verdict(good, true)], [moved]).join()).toContain("without a decision");
  });

  test("evidence that is missing or about another change is reported", () => {
    expect(replayMerges([verdict({ testsPassed: true }, true)], [pull]).join()).toContain(
      "not complete",
    );
    expect(replayMerges([verdict(good, true)], [{ ...pull, lines: 90 }]).join()).toContain(
      "it changes 2 and 90",
    );
  });
});
