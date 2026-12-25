import { describe, expect, test } from "bun:test";
import type { AgentFailure, AgentRunner, TaskSpec } from "../../shared/kernel/ports";
import { err, ok } from "../../shared/kernel/result";
import { AgentStop, stoppableAgent } from "./stoppable-agent";

const usage = { costUsd: 0.5, inputTokens: 10, outputTokens: 2, durationMs: 1 };
const spec: TaskSpec = {
  prompt: "do it",
  allowedTools: [],
  cwd: "/repo",
  model: "sonnet",
  effort: "low",
  maxTurns: 1,
  maxBudgetUsd: 1,
  timeoutMs: 1000,
};

function world(failure?: AgentFailure, during: () => void = () => {}) {
  let calls = 0;
  const runTask: AgentRunner["runTask"] = async () => {
    calls++;
    during();
    return failure ? err(failure) : ok({ summary: "done", usage, turns: 1, sessionId: "" });
  };
  const agent: AgentRunner = { runTask, decide: async () => err(failure as AgentFailure) };
  return { agent, calls: () => calls };
}

describe("an agent of a command that is stopping", () => {
  test("starts no new call", async () => {
    const stop = new AgentStop();
    const w = world();
    const agent = stoppableAgent(w.agent, stop);
    expect((await agent.runTask(spec)).ok).toBe(true);
    stop.killAll();
    expect(await agent.runTask(spec)).toMatchObject({
      ok: false,
      error: { kind: "aborted", usage: { costUsd: 0 } },
    });
    expect(w.calls()).toBe(1);
  });

  test("ends the call in flight as aborted, with what it used", async () => {
    const stop = new AgentStop();
    const killed: AgentFailure = { kind: "execution", message: "exit 143", usage };
    const w = world(killed, () => stop.killAll());
    expect(await stoppableAgent(w.agent, stop).runTask(spec)).toEqual(
      err({ ...killed, kind: "aborted" }),
    );
  });

  test("keeps the answer of a call that finished, and every failure before the stop", async () => {
    const stop = new AgentStop();
    const failed: AgentFailure = { kind: "transient", message: "busy", usage };
    expect(await stoppableAgent(world(failed).agent, stop).runTask(spec)).toEqual(err(failed));
    const last = stoppableAgent(world(undefined, () => stop.killAll()).agent, stop);
    expect((await last.runTask(spec)).ok).toBe(true);
  });
});
