import { describe, expect, test } from "bun:test";
import {
  askA2ATask,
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
      if (url.endsWith("/agent-card.json")) return new Response("", { status: 404 });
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

  const local = { origin: "http://127.0.0.1:1", allowLoopback: true, taskId: "t1" };
  const answers = (body: BodyInit, status = 200) => {
    const asked: { method?: string; auth?: string | null }[] = [];
    const fetchImpl = (async (_: unknown, init?: RequestInit) => {
      if (!init?.body) return new Response("", { status: 404 });
      const { method } = JSON.parse(String(init.body)) as { method: string };
      asked.push({ method, auth: new Headers(init?.headers).get("authorization") });
      return new Response(body, { status });
    }) as typeof fetch;
    return { asked, fetchImpl };
  };

  test("asks about a task with the token, and tells why the other agent refuses", async () => {
    const good = answers('{"result":{"state":"working"}}');
    const got = await askA2ATask("tasks/get", { ...local, token: "k", ...good });
    expect(got).toEqual({ ok: true, value: { result: { state: "working" } } });
    expect(good.asked).toEqual([{ method: "tasks/get", auth: "Bearer k" }]);
    const bad = answers('{"error":{"code":-32001,"message":"Task not found: t1"}}', 404);
    const refused = await askA2ATask("tasks/cancel", { ...local, ...bad });
    expect(refused).toMatchObject({ ok: false, error: expect.stringContaining("Task not found") });
    expect(bad.asked[0]?.auth).toBeNull();
    const quiet = answers('{"error":{"message":"no"}}');
    expect(await sendA2ATask({ ...local, skill: "s", text: "t", ...quiet })).toMatchObject({
      ok: false,
      error: "A2A tasks/send failed: no",
    });
  });

  test("tells each frame as it comes, and gives up on an agent that went silent", async () => {
    const enc = new TextEncoder();
    const frames = ['event: task.status\ndata: {"a"', ":1}\n\n: still here\n\n", 'data: "end"\n\n'];
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const f of frames) c.enqueue(enc.encode(f));
        c.close();
      },
    });
    const seen: unknown[] = [];
    const ask = { ...local, skill: "s", text: "t" };
    const all = await streamA2ATask({ ...ask, ...answers(body) }, (e) => seen.push(e.data));
    expect(seen).toEqual([{ a: 1 }, "end"]);
    expect(all).toMatchObject({
      ok: true,
      value: [{ event: "task.status" }, { event: "message" }],
    });

    const hangs = ((_: unknown, init?: RequestInit) =>
      new Promise((_done, fail) => {
        init?.signal?.addEventListener("abort", () => fail(init.signal?.reason));
      })) as unknown as typeof fetch;
    const silent = await streamA2ATask({ ...ask, fetchImpl: hangs, timeoutMs: 20 });
    expect(silent).toMatchObject({ ok: false, error: expect.stringContaining("went silent") });
  });
});
