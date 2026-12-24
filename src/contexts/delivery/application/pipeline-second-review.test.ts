import { describe, expect, test } from "bun:test";
import type { AgentRunner, TaskSpec } from "../../../shared/kernel/ports";
import { err, ok } from "../../../shared/kernel/result";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";

const usage = { costUsd: 0.3, inputTokens: 1, outputTokens: 1, durationMs: 1 };

/** Runs a pipeline whose second reviewer gives these answers in turn; null is an error. */
async function runWith(answers: readonly (string | null)[], required = true) {
  const env = makePipelinePorts();
  const asked: TaskSpec[] = [];
  const agent: AgentRunner = {
    decide: async () => err({ kind: "execution", message: "unused", usage }),
    runTask: async (spec) => {
      const summary = answers[Math.min(asked.length, answers.length - 1)];
      asked.push(spec);
      if (summary == null) return err({ kind: "auth", message: "bad key", usage });
      return ok({ summary, usage, turns: 1, sessionId: "s" });
    },
  };
  const ports = { ...env.ports, secondReviewer: { agent, model: "gpt-x", required } };
  const args = parsePipelineArgs(["start", "--goal", "Add JWT", "--skip-gates"]);
  if (!args.ok) throw new Error(args.error);
  const out: string[] = [];
  const res = await runPipelineCommand(args.value, ports, (line) => out.push(line));
  if (!res.ok) throw new Error(res.error.message);
  return { status: res.value.status, asked, out: out.join("\n"), costs: env.recordedCosts };
}

describe("a model of another company reads the change last (ADR-0066)", () => {
  test("it is asked once, without tools, and its cost is counted", async () => {
    const { status, asked, out, costs } = await runWith(["Fine.\nVERDICT: APPROVE"]);
    expect(status).toBe("complete");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ model: "gpt-x", allowedTools: [] });
    expect(out).toContain("Second review by gpt-x: approved");
    expect(costs.at(-1)).toMatchObject({ model: "gpt-x", costUsd: 0.3 });
  });

  test("what it blocks goes back to the build, and it reads the repair", async () => {
    const { status, asked, out } = await runWith([
      "[Blocking] The token is never checked.\nVERDICT: REQUEST_CHANGES",
      "VERDICT: APPROVE",
    ]);
    expect(out).toContain("Self-healing cycle");
    expect(asked).toHaveLength(2);
    expect(status).toBe("complete");
  });

  test("without its verdict there is no approval and no new build", async () => {
    const { status, out } = await runWith([null]);
    expect(status).toBe("failed");
    expect(out).toContain("bad key");
    expect(out).not.toContain("Self-healing cycle");
  });

  test("with the override the run goes on and says so", async () => {
    const { status, out } = await runWith([null], false);
    expect(status).toBe("complete");
    expect(out).toContain("No second review by gpt-x, going on without it");
  });

  test("the override does not silence what it blocks", async () => {
    const { status } = await runWith(["[Blocking] Wrong.\nVERDICT: REQUEST_CHANGES"], false);
    expect(status).toBe("failed");
  });
});
