import { expect, test } from "bun:test";
import type { AgentRunner } from "../../../shared/kernel/ports";
import { ok } from "../../../shared/kernel/result";
import { fakeLoopPorts } from "../../../testing/fake-loop-ports";
import { parseLoopArgs } from "../domain/loop-args";
import { runLoop } from "./loop";

test("each iteration says how full the context got and how much test output was cut", async () => {
  const { ports, durability } = fakeLoopPorts({
    responses: ["Half done.", "Done.\nLOOP_COMPLETE"],
  });
  const agent: AgentRunner = {
    ...ports.agent,
    runTask: async (spec) => {
      const res = await ports.agent.runTask(spec);
      const usage = { contextPct: 42, cachedTokens: 7 };
      return res.ok ? ok({ ...res.value, usage: { ...res.value.usage, ...usage } }) : res;
    },
  };
  let runs = 0;
  const commands = {
    run: async () => {
      const failed = runs++ === 0;
      const [tail, output] = failed ? ["end", `${"x".repeat(5000)}end`] : ["ok", "ok"];
      return ok({ passed: !failed, timedOut: false, tail, output });
    },
  };
  const args = parseLoopArgs(["Add widget", "--test-cmd", "bun test"]);
  if (!args.ok || args.value.kind !== "run") throw new Error("the arguments are fine");
  const res = await runLoop(args.value.options, { ...ports, agent, commands }, () => {});
  if (!res.ok) throw new Error(res.error.message);
  const events = await durability.journal.read(res.value.runId);
  const used = events.ok ? events.value.filter((e) => e.type === "loop.context_efficiency") : [];
  expect(used).toHaveLength(2);
  expect(used[0]?.data).toMatchObject({ budget_utilization: 42, cached_tokens: 7, trim_ratio: 0 });
  const second = used[1]?.data as { raw_prompt_chars: number; trimmed_prompt_chars: number };
  expect(second.raw_prompt_chars - second.trimmed_prompt_chars).toBe(5000);
});
