import { describe, expect, test } from "bun:test";
import type { TaskSpec } from "../../shared/kernel/ports";
import { CliAgentRunner } from "./cli-agent-runner";
import { SandboxAgentRunner } from "./sandbox-agent-runner";
import { meterStream, SpendMeter } from "./spend-meter";

/** One content block, as Claude Code 2.1.357 prints it: the output count is the one from the start. */
const block = (id: string, content: object, model = "claude-opus-5-6") => ({
  type: "assistant",
  message: {
    ...{ id, model, role: "assistant", content: [content] },
    usage: {
      ...{ input_tokens: 1000, output_tokens: 2 },
      ...{ cache_creation_input_tokens: 20_000, cache_read_input_tokens: 100_000 },
    },
  },
  session_id: "s-1",
});
const text = (length: number) => ({ type: "text", text: "x".repeat(length) });
const STREAM = [
  { type: "system", subtype: "init", session_id: "s-1" },
  block("m1", text(4000)),
  block("m1", { type: "tool_use", id: "t1", name: "Bash", input: { command: "bun test" } }),
  { type: "user", message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } },
  block("m2", text(400)),
];
const printed = `${STREAM.map((m) => JSON.stringify(m)).join("\n")}\n{"type":"assistant","mess`;

const TASK: TaskSpec = {
  ...{ prompt: "p", cwd: "/work/repo", model: "opus", effort: "high", allowedTools: [] },
  ...{ maxTurns: 5, maxBudgetUsd: 1, timeoutMs: 10_000 },
};
const stopped = (stdout: string, timedOut: boolean, exitCode = 143) => ({
  run: async () => ({ exitCode, stdout, stderr: "", timedOut }),
});
const cli = (stdout: string, timedOut: boolean, exitCode?: number) =>
  new CliAgentRunner(stopped(stdout, timedOut, exitCode), { PATH: "/usr/bin", HOME: "/home/dev" });

describe("what a stopped call has used", () => {
  test("each answer counts once, cached tokens at their own price", () => {
    const spent = meterStream(printed).spent();
    expect(spent.inputTokens).toBe(242_000);
    expect(spent.outputTokens).toBe(1000 + 6 + 100);
    // Opus: (1000 + 25,000 + 5,000) input tokens at $4 per million, twice, and 1,106 at $20.
    expect(spent.costUsd).toBeCloseTo(0.248 + 0.0221, 3);
  });

  test("the fullest answer says how full the context got, once the size of the window is known", () => {
    const meter = meterStream(printed);
    const window = { "claude-opus-5-6": { contextWindow: 200_000 } };
    expect(meter.context(window)).toEqual({ cachedTokens: 200_000, contextPct: 60.5 });
    expect(meter.context()).toEqual({ cachedTokens: 200_000 });
  });

  test("the model of each answer sets its price", () => {
    const cost = (model: string) => {
      const meter = new SpendMeter();
      meter.add(block("m1", text(400), model));
      return meter.spent().costUsd;
    };
    expect(cost("claude-haiku-5-5")).toBeLessThan(cost("claude-sonnet-5-6"));
    expect(cost("claude-sonnet-5-6")).toBeLessThan(cost("claude-opus-5-6"));
  });

  test("a long prompt costs Haiku five times as much, and no other model more", () => {
    const cost = (model: string, cached: number) => {
      const meter = new SpendMeter();
      const usage = { input_tokens: 0, output_tokens: 1_000_000, cache_creation_input_tokens: 0 };
      const message = { id: "m1", model, content: [], usage };
      meter.add({
        type: "assistant",
        message: { ...message, usage: { ...usage, cache_read_input_tokens: cached } },
      });
      return meter.spent().costUsd;
    };
    expect(cost("claude-haiku-5-5", 100_000)).toBeCloseTo(0.501, 4);
    expect(cost("claude-haiku-5-5", 200_000)).toBeCloseTo(2.51, 4);
    expect(cost("claude-opus-5-6", 200_000)).toBeCloseTo(20.04, 4);
  });

  test("nothing said is nothing spent", () => {
    expect(meterStream("").spent().costUsd).toBe(0);
    expect(meterStream("not json\n{}").spent().costUsd).toBe(0);
  });
});

describe("a claude call without a last message", () => {
  test("that timed out reports what it used until then", async () => {
    const res = await cli(printed, true).runTask(TASK);
    expect(!res.ok && res.error).toMatchObject({
      ...{ kind: "timeout", usage: { inputTokens: 242_000, outputTokens: 1106 } },
    });
    expect(!res.ok && res.error.usage.costUsd).toBeGreaterThan(0.26);
  });

  test("that ended early is a failure with its cost, never an answer", async () => {
    for (const exitCode of [0, 137]) {
      const res = await cli(printed, false, exitCode).runTask(TASK);
      expect(!res.ok && res.error).toMatchObject({
        ...{ kind: "execution", message: `claude ended without an answer (exit ${exitCode})` },
        usage: { inputTokens: 242_000 },
      });
    }
  });

  test("the sandboxed agent reports it too", async () => {
    const config = { uid: 1000, gid: 1000, readOnlyRoot: true, network: "none" } as const;
    const env = { PATH: "/usr/bin" };
    const process = stopped(printed, true);
    const runner = new SandboxAgentRunner(process, { ...config, backend: "bwrap" }, env);
    const res = await runner.runTask(TASK);
    expect(!res.ok && res.error).toMatchObject({
      ...{ kind: "timeout", usage: { inputTokens: 242_000 } },
    });
  });
});
