import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRunner, TaskSpec } from "../../src/shared/kernel/ports";
import { ok } from "../../src/shared/kernel/result";
import { CASES } from "./planted-cases";
import { type Arm, outcomeOf, reviewCase } from "./planted-review";

const root = mkdtempSync(join(tmpdir(), "sw-review-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function reviewed(arm: Arm, summary: string) {
  const seen: TaskSpec[] = [];
  const usage = { costUsd: 0.1, inputTokens: 1, outputTokens: 1, durationMs: 1 };
  const agent = {
    runTask: async (task: TaskSpec) => {
      seen.push(task);
      return ok({ summary, usage, turns: 1, sessionId: "s" });
    },
    decide: async () => {
      throw new Error("unused");
    },
  } as unknown as AgentRunner;
  const first = CASES[0];
  if (!first) throw new Error("no cases");
  return { ...(await reviewCase(root, first, "wrong", arm, { agent })), seen };
}

test("the two arms differ only in the map and in the rule that speaks of it", async () => {
  const before = await reviewed("diff only", "VERDICT: APPROVE");
  const after = await reviewed("with the map", "VERDICT: APPROVE");
  expect([before.outcome, after.outcome]).toEqual(["missed", "missed"]);
  const [old, now] = [before.seen[0], after.seen[0]];
  expect(`${old?.prompt}${old?.data}`).not.toContain("What this run recorded");
  expect(old?.data).toContain("Locked acceptance tests");
  expect(old?.data).toContain("Diff stat:");
  expect(now?.prompt.startsWith(old?.prompt ?? "?")).toBe(true);
  expect(now?.data).toContain("An empty list has 0 pages. -> locked test paginate.test.ts");
  expect(now?.data).toContain("`bun test` passed.");
  expect(now?.data).toContain("the builder CLAIMS, unchecked");
});

test("a refusal is a find on the wrong version and a false alarm on the right one", async () => {
  const r = await reviewed("diff only", "- [Blocking] pages is 1\nVERDICT: REQUEST_CHANGES");
  expect([r.outcome, r.notes.at(-1)?.includes("pages is 1")]).toEqual(["found", true]);
  expect(outcomeOf("right", true, true)).toBe("false alarm");
  expect(outcomeOf("right", false, true)).toBe("clean");
  expect(outcomeOf("wrong", true, false)).toBe("no answer");
});
