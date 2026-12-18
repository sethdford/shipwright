import { describe, expect, test } from "bun:test";
import {
  discoverA2AAgentCard,
  sendA2ATask,
  streamA2ATask,
  validateA2AOrigin,
} from "./http-a2a-client";

describe("outbound A2A v1.0 HTTP/SSE client", () => {
  test("blocks cloud metadata SSRF origins and non-https external origins", () => {
    expect(validateA2AOrigin("http://169.254.169.254").ok).toBe(false);
    expect(validateA2AOrigin("http://agent.example.com").ok).toBe(false);
    expect(validateA2AOrigin("http://127.0.0.1:8787", false).ok).toBe(false);
    expect(validateA2AOrigin("http://127.0.0.1:8787", true).ok).toBe(true);
    expect(validateA2AOrigin("https://agent.example.com").ok).toBe(true);
  });

  test("discovers Agent Card, sends tasks with fence/budget headers, and parses SSE streams", async () => {
    let seenFence = "";
    let seenBudget = "";
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (url.endsWith("/.well-known/agent.json")) {
        return new Response(
          JSON.stringify({
            name: "specialist-agent",
            url: "https://agent.example.com",
            version: "1.0.0",
          }),
          { status: 200 },
        );
      }
      seenFence = headers["X-Shipwright-Fence-Token"] ?? "";
      seenBudget = headers["X-Shipwright-Max-Budget-Usd"] ?? "";
      const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string };
      if (body.method === "tasks/sendSubscribe") {
        return new Response(
          'event: task.status\ndata: {"state":"working"}\n\nevent: task.artifact\ndata: {"state":"completed","ok":true}\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: "t1", result: { state: "completed" } }),
        {
          status: 200,
        },
      );
    }) as typeof fetch;

    const card = await discoverA2AAgentCard("https://agent.example.com", { fetchImpl: mockFetch });
    expect(card.ok).toBe(true);
    if (card.ok) expect(card.value.name).toBe("specialist-agent");

    const sent = await sendA2ATask({
      origin: "https://agent.example.com",
      skill: "security-audit",
      text: "Check auth module",
      fenceToken: "run-1:epoch-4",
      maxBudgetUsd: 1.5,
      fetchImpl: mockFetch,
    });
    expect(sent.ok).toBe(true);
    expect(seenFence).toBe("run-1:epoch-4");
    expect(seenBudget).toBe("1.5");

    const frames = await streamA2ATask({
      origin: "https://agent.example.com",
      skill: "security-audit",
      text: "Stream audit",
      fetchImpl: mockFetch,
    });
    expect(frames.ok).toBe(true);
    if (frames.ok) {
      expect(frames.value.map((f) => f.event)).toEqual(["task.status", "task.artifact"]);
    }
  });
});
