import { describe, expect, test } from "bun:test";
import type { AgentFailureKind, TaskSpec } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { parseLoopArgs } from "../domain/loop-args";
import type { LoopPorts } from "../loop-ports";
import { createLoopFrontierState, verifyCandidateWithProbeCritic } from "./loop-frontier";

const usage = { costUsd: 0.5, inputTokens: 100, outputTokens: 10, durationMs: 10 };
const APPROVED = 'PROBE_VERDICT_JSON: {"approved":true,"summary":"fine"}';
const REJECTED =
  'PROBE_VERDICT_JSON: {"approved":false,"summary":"no","defects":[{"severity":"blocker","location":"a.ts:1","evidence":"throws"}]}';

/** One critic after another; each says something, or stops with a failure kind. */
async function judge(critics: readonly (string | { readonly stopped: AgentFailureKind })[]) {
  const prompts: string[] = [];
  const lines: string[] = [];
  const agent = {
    runTask: async (spec: TaskSpec) => {
      const answer = critics[prompts.length] ?? "";
      prompts.push(spec.prompt);
      return typeof answer === "string"
        ? ok({ summary: answer, usage, turns: 1, sessionId: "s" })
        : err({ kind: answer.stopped, message: `critic: ${answer.stopped}`, usage });
    },
  };
  const ports = {
    agent,
    durability: { journal: { append: async () => ok(undefined) } },
    git: { statusShort: async () => " M a.ts" },
    artifacts: { write: async () => ok(undefined) },
    probeFork: {
      withCandidateFork: async <T>(_r: string, _b: string, fn: (d: string) => Promise<T>) =>
        ok(await fn("/tmp/fork")) as Result<T, never>,
    },
    now: () => 0,
  } as unknown as LoopPorts;
  const args = parseLoopArgs(["Fix it", "--test-cmd", "bun test", "--audit-agent"], {});
  if (!args.ok || args.value.kind !== "run") throw new Error("parse failed");
  const ctx = createLoopFrontierState(
    args.value.options,
    "/repo",
    1 as never,
    ports,
    (l) => lines.push(l),
    "",
  );
  const spent = { costUsd: 0, inputTokens: 0, outputTokens: 0 };
  const state = { goal: "Fix it", loopStartCommit: "abc", ...spent };
  const res = await verifyCandidateWithProbeCritic(state as never, ctx);
  return { ...res, ctx, prompts, lines };
}

describe("a probe critic without a verdict (ADR-0059)", () => {
  test("another critic is asked, and the builder hears nothing of it", async () => {
    const r = await judge([{ stopped: "timeout" }, "Reached max turns", APPROVED]);
    expect(r.accepted).toBe(true);
    expect(r.prompts).toHaveLength(3);
    expect(r.prompts[0]).not.toContain("An earlier critic ended without a verdict");
    expect(r.prompts[1]).toContain("An earlier critic ended without a verdict");
    expect(r.ctx.testFeedback).toBe("");
    expect(r.state.costUsd).toBe(1.5);
  });

  test("a verdict from the second critic counts as any other", async () => {
    const r = await judge(["", REJECTED]);
    expect(r.accepted).toBe(false);
    expect(r.ctx.testFeedback).toContain("a.ts:1: throws");
    expect(r.state.status).not.toBe("circuit_breaker");
  });

  test("three critics without a verdict stop the loop: the change is not accepted", async () => {
    const r = await judge(["", "", "", APPROVED]);
    expect(r.accepted).toBe(false);
    expect(r.prompts).toHaveLength(3);
    expect(r.state.status).toBe("circuit_breaker");
    expect(r.ctx.testFeedback).toBe("");
    expect(r.lines.at(-1)).toStartWith("✗ Loop stopped: no probe critic gave a verdict");
  });

  test("a refused account is not asked again", async () => {
    const r = await judge([{ stopped: "auth" }, APPROVED]);
    expect(r.accepted).toBe(false);
    expect(r.prompts).toHaveLength(1);
  });
});
