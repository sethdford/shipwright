import { describe, expect, test } from "bun:test";
import type { TaskSpec } from "../../shared/kernel/ports";
import { secondReviewerOf } from "./other-providers";

const ON = { SHIPWRIGHT_MULTI_MODEL: "1" };
const SPEC: TaskSpec = {
  ...{ prompt: "Review", data: "+ a", cwd: "/tmp", model: "", effort: "high", allowedTools: [] },
  ...{ maxTurns: 1, maxBudgetUsd: 1, timeoutMs: 5000 },
};

describe("the second reviewer is a model of another company", () => {
  test("there is none until one is switched on and set up", () => {
    expect(secondReviewerOf({})).toBeNull();
    expect(secondReviewerOf({ OPENAI_API_KEY: "k" })).toBeNull();
    expect(secondReviewerOf(ON)).toBeNull();
  });

  test("the key that is there picks the company", () => {
    const model = (env: Record<string, string>) => secondReviewerOf({ ...ON, ...env })?.model;
    expect(model({ OPENAI_API_KEY: "k" })).toStartWith("gpt-");
    expect(model({ GEMINI_API_KEY: "k" })).toStartWith("gemini-");
    const local = { SHIPWRIGHT_LOCAL_LLM_URL: "http://localhost:1/v1" };
    expect(model({ ...local, SHIPWRIGHT_LOCAL_LLM_MODEL: "my-coder" })).toBe("my-coder");
    expect(model({ OPENAI_API_KEY: "k", SHIPWRIGHT_REVIEW_MODEL: "gpt-7" })).toBe("gpt-7");
  });

  test("its verdict is required unless the override is set", () => {
    const env = { ...ON, OPENAI_API_KEY: "k" };
    expect(secondReviewerOf(env)?.required).toBe(true);
    const loose = { ...env, SHIPWRIGHT_ALLOW_CORRELATED_REVIEW: "1" };
    expect(secondReviewerOf(loose)?.required).toBe(false);
  });

  test("a named model whose company is not set up says so instead of being left out", async () => {
    const reviewer = secondReviewerOf({ SHIPWRIGHT_REVIEW_MODEL: "gemini-4-carbon" });
    const res = await reviewer?.agent.runTask(SPEC);
    expect(res?.ok === false && res.error.message).toContain("google set up");
  });

  test("it asks the named model at the address that was set", async () => {
    const seen: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const body = (await req.json()) as { model: string };
        seen.push(`${new URL(req.url).pathname} ${body.model}`);
        return Response.json({
          choices: [{ message: { content: "VERDICT: APPROVE" } }],
          usage: { prompt_tokens: 1_000_000, completion_tokens: 0 },
        });
      },
    });
    try {
      const reviewer = secondReviewerOf({
        ...{ ...ON, SHIPWRIGHT_LOCAL_LLM_URL: `${server.url}v1`, SHIPWRIGHT_REVIEW_MODEL: "qwen" },
      });
      const res = await reviewer?.agent.runTask({ ...SPEC, model: "qwen" });
      expect(res?.ok && res.value).toMatchObject({ summary: "VERDICT: APPROVE" });
      expect(res?.ok && res.value.usage.costUsd).toBe(0);
      expect(seen).toEqual(["/v1/chat/completions qwen"]);
    } finally {
      server.stop(true);
    }
  });
});
