import { expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";

test("a stop offers more repair builds only when resuming that way runs one", async () => {
  const path = "tests/limit.test.ts";
  const config = { adversarial: true, max_cycles: 3 };
  const stages = [
    { id: "intake" as const, enabled: true, gate: "auto" as const, config: {} },
    { id: "build" as const, enabled: false, gate: "auto" as const, config: {} },
    { id: "compound_quality" as const, enabled: true, gate: "auto" as const, config },
  ];
  const { ports, artifacts } = makePipelinePorts({ template: { ...TEMPLATE, stages } });
  const usage = { costUsd: 0.1, inputTokens: 500, outputTokens: 10, durationMs: 1 };
  const found = JSON.stringify({
    tests: [{ path, claim: "limit is wrong", content: 'test("limit")' }],
  });
  let builds = 0;
  const runTask: typeof ports.agent.runTask = async (req) => {
    const attacks = req.prompt.includes("adversarial tester");
    if (!attacks && !req.prompt.includes("TEST: VALID")) return ports.agent.runTask(req);
    const summary = attacks ? `\`\`\`json\n${found}\n\`\`\`` : "It is fair.\nTEST: VALID";
    return ok({ summary, usage, turns: 1, sessionId: "a" });
  };
  const suite: typeof ports.commands.run = async (_cmd, cwd) => {
    const fails = cwd === "/tmp/scratch" && artifacts.has(`${cwd}/${path}`);
    const tail = fails ? "(fail) limit [1.00ms]\n 1 fail" : "ok";
    return ok({ passed: !fails, timedOut: false, tail });
  };
  const runBuildLoop: typeof ports.loopRunner.runBuildLoop = async () => {
    builds += 1;
    return ok({ output: "LOOP_COMPLETE" });
  };
  const all: typeof ports = {
    ...ports,
    git: { ...ports.git, diffText: async () => "diff --git a/a.ts b/a.ts\n+ok" },
    commands: { run: suite },
    agent: { ...ports.agent, runTask },
    loopRunner: { runBuildLoop },
  };
  const go = async (args: readonly string[]): Promise<string> => {
    const parsed = parsePipelineArgs([...args]);
    if (!parsed.ok) throw new Error(parsed.error);
    const lines: string[] = [];
    await runPipelineCommand(parsed.value, all, (l) => {
      lines.push(l);
    });
    return lines.join("\n");
  };

  const stop = await go(["start", "--goal", "Add JWT", "--test-cmd", "bun test"]);
  expect(stop).toContain("Stage compound_quality failed");
  expect(builds).toBe(0);

  const advised = /pipeline resume --self-heal (\d+)/.exec(stop);
  if (advised) {
    await go(["resume", "--self-heal", advised[1] ?? "2"]);
    // The stop said that this allows more repair builds.
    expect(builds).toBeGreaterThan(0);
  }
});
