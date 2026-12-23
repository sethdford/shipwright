import { describe, expect, test } from "bun:test";
import type { ProcessRunner, TaskSpec } from "../../shared/kernel/ports";
import { CliAgentRunner } from "./cli-agent-runner";

const TASK: TaskSpec = {
  prompt: "Write a plan",
  cwd: "/work/repo",
  model: "opus",
  effort: "high",
  allowedTools: ["Read"],
  maxTurns: 5,
  maxBudgetUsd: 1,
  timeoutMs: 10_000,
};

const answering = (exitCode: number, stdout: string, stderr = "") => {
  const run: ProcessRunner["run"] = async () => ({ exitCode, stdout, stderr, timedOut: false });
  return new CliAgentRunner({ run }, { PATH: "/usr/bin", HOME: "/home/dev" }).runTask(TASK);
};

const record = (fields: object) => JSON.stringify({ type: "result", ...fields });

describe("a claude call that the model API refused", () => {
  test.each([
    ["Invalid API key · Fix external API key", "auth"],
    ["Credit balance is too low", "auth"],
    ["You've hit your weekly limit · resets Dec 25, 12am (UTC)", "usage_limit"],
    ["Failed to authenticate. API Error: 403 OAuth token does not meet scope", "auth"],
    ["API Error: Request rejected (429) · rate limit", "transient"],
    ["There's an issue with the selected model", "execution"],
  ])("%s is a failure, never the agent's answer", async (result, kind) => {
    const res = await answering(1, record({ subtype: "success", is_error: true, result }));
    expect(res).toMatchObject({ ok: false, error: { kind, message: result } });
  });

  test("plain text and stderr are reasons too", async () => {
    expect(await answering(1, "Not logged in")).toMatchObject({
      ok: false,
      error: { kind: "auth", message: "Not logged in" },
    });
    expect(await answering(127, "", "claude: not found\n")).toMatchObject({
      ok: false,
      error: { kind: "execution", message: "claude: not found" },
    });
  });

  test("a call that ran out of turns says so, and keeps its session and its cost", async () => {
    const usage = { input_tokens: 5, output_tokens: 7 };
    const stopped = { subtype: "error_max_turns", is_error: true, session_id: "s1", usage };
    const res = await answering(1, record(stopped));
    expect(res).toMatchObject({
      ok: false,
      error: { kind: "max_turns", sessionId: "s1", usage: { inputTokens: 5, outputTokens: 7 } },
    });
  });
});
