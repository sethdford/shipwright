import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import type { PipelineStartOptions, PipelineState } from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";
import { runOrchestrator } from "./pipeline-orchestrator";

const SHA = "a".repeat(40);
const STAGES = [{ id: "merge" as const, enabled: true, gate: "auto" as const, config: {} }];

const INITIAL = {
  runId: "run-1",
  goal: "g",
  issueNumber: "",
  issueLabels: [],
  prUrl: "https://github.com/o/r/pull/42",
  branch: "b",
  baseBranch: "main",
  templateDefaults: {},
  stages: STAGES,
  stageStatuses: { merge: "pending" },
  skipGates: true,
  stewardDone: true,
  selfHealCount: 0,
  maxSelfHeal: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  reassessmentSkips: [],
} as unknown as PipelineState;

function world() {
  const durability = createInMemoryDurability(() => 1_700_000_000_000);
  const merged: number[] = [];
  const looked: string[] = [];
  const pull = {
    number: 42,
    state: "open",
    headSha: SHA,
    baseSha: "b".repeat(40),
    headRef: "x",
    crossRepository: false,
  };
  const check = { name: "test", status: "completed", conclusion: "success", jobId: 1 };
  const ports = {
    durability,
    now: () => 1_700_000_000_000,
    sleep: async () => {},
    steward: {
      reader: {
        self: async () => ok("bot"),
        pull: async () => ok(pull),
        checkRuns: async () => ok([check]),
        permission: async () => ok("read"),
        jobLog: async () => ok(""),
        comments: async () => ok([]),
      },
      writer: {},
      change: {},
      queue: durability.queue,
    },
    git: {
      headSha: async () => {
        looked.push("rule");
        return ok(SHA);
      },
    },
    artifacts: {
      read: async (p: string) => err({ kind: "not_found", message: p }),
      write: async () => ok(undefined),
      exists: async () => false,
      remove: async () => ok(undefined),
      list: async () => ok([]),
    },
    costs: { record: async () => {} },
    githubWriter: {
      commentOnIssue: async () => ok("done"),
      mergePullRequestSquash: async (_f: unknown, _k: unknown, pr: number) => {
        merged.push(pr);
        pull.state = "merged";
        return ok("done");
      },
    },
  } as unknown as PipelinePorts;
  const opts = { noGithub: false, ciMode: true, model: "opus" } as PipelineStartOptions;
  const template = { name: "t", description: "", defaults: {}, stages: STAGES };
  const run = (state: PipelineState) =>
    runOrchestrator("/repo", template, opts, state, ports, () => {});
  return { durability, merged, looked, run };
}

describe("a merge the rule refuses waits for a person", () => {
  test("--skip-gates does not merge it; approve then resume does, without asking the rule again", async () => {
    const w = world();
    const first = await w.run(INITIAL);
    expect(first.ok && first.value.status).toBe("waiting_approval");
    expect(first.ok && first.value.exitCode).toBe(0);
    expect(w.merged).toEqual([]);
    expect(w.looked).toEqual(["rule"]);

    const held = { ...INITIAL, stageStatuses: { merge: "waiting_approval" } } as PipelineState;
    const still = await w.run(held);
    expect(still.ok && still.value.status).toBe("waiting_approval");
    expect(w.merged).toEqual([]);

    w.looked.length = 0;
    await w.durability.signals.send({
      runId: "run-1",
      name: "approve:merge",
      payload: {},
    });
    const done = await w.run(held);
    expect(done.ok && done.value.status).toBe("complete");
    expect(w.merged).toEqual([42]);
    expect(w.looked).toEqual([]);
  });
});
