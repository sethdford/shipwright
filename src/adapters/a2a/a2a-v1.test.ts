import { afterEach, describe, expect, test } from "bun:test";
import {
  AgentCard,
  Message,
  type Task,
  TaskArtifactUpdateEvent,
  TaskState,
  TaskStatusUpdateEvent,
} from "@a2a-js/sdk";
import {
  AgentEvent,
  type AgentExecutor,
  DefaultRequestHandler,
  InMemoryTaskStore,
  JsonRpcTransportHandler,
  ServerCallContext,
} from "@a2a-js/sdk/server";
import { v1Endpoint } from "./a2a-v1";
import { askA2ATask, discoverA2AAgentCard, sendA2ATask, streamA2ATask } from "./http-a2a-client";

const servers: { stop: (now: boolean) => unknown }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

const at = "2026-12-25T10:00:00.000Z";
const saidBy = (text: string, taskId: string, contextId: string) =>
  Message.fromJSON({ messageId: "a1", role: "ROLE_AGENT", taskId, contextId, parts: [{ text }] });

/** Another vendor's agent, built with the official kit: it answers with what it was asked. */
const echo: AgentExecutor = {
  async execute({ taskId, contextId, userMessage }, bus) {
    const first = userMessage.parts[0]?.content;
    const text = first?.$case === "text" ? first.value : "";
    if (text === "hi") {
      bus.publish(AgentEvent.message(saidBy("hello yourself", "", contextId)));
      return bus.finished();
    }
    const status = (state: TaskState, message?: Message) => ({ state, message, timestamp: at });
    const task: Task = {
      id: taskId,
      contextId,
      status: status(TaskState.TASK_STATE_WORKING, saidBy("on it", taskId, contextId)),
      artifacts: [],
      history: [userMessage],
      metadata: undefined,
    };
    bus.publish(AgentEvent.task(task));
    if (text === "wait") return;
    const artifact = {
      artifactId: "a1",
      name: "report",
      parts: [
        { data: { text, skill: userMessage.metadata?.skill }, mediaType: "application/json" },
      ],
    };
    const ids = { taskId, contextId };
    bus.publish(AgentEvent.artifactUpdate(TaskArtifactUpdateEvent.fromJSON({ ...ids, artifact })));
    const done = TaskStatusUpdateEvent.fromJSON({
      ...ids,
      status: { state: "TASK_STATE_COMPLETED", timestamp: at },
    });
    bus.publish(AgentEvent.statusUpdate(done));
    bus.finished();
  },
  async cancelTask(taskId, bus) {
    const status = { state: "TASK_STATE_CANCELED", timestamp: at };
    bus.publish(
      AgentEvent.statusUpdate(TaskStatusUpdateEvent.fromJSON({ taskId, contextId: "c", status })),
    );
    bus.finished();
  },
};

function sse(answers: AsyncIterable<unknown>): Response {
  const body = new ReadableStream<string>({
    async start(c) {
      for await (const answer of answers) c.enqueue(`data: ${JSON.stringify(answer)}\n\n`);
      c.close();
    },
  });
  return new Response(body.pipeThrough(new TextEncoderStream()), {
    headers: { "content-type": "text/event-stream" },
  });
}

function vendor(): string {
  const seen: { rpc?: JsonRpcTransportHandler } = {};
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { origin, pathname } = new URL(req.url);
      const card = {
        name: "echo",
        version: "1.0.0",
        capabilities: { streaming: true },
        skills: [{ id: "echo", name: "Echo" }],
        supportedInterfaces: [
          { url: `${origin}/rpc/v1`, protocolBinding: "JSONRPC", protocolVersion: "1.0" },
        ],
      };
      if (pathname === "/.well-known/agent-card.json") return Response.json(card);
      if (pathname !== "/rpc/v1") return new Response("", { status: 404 });
      seen.rpc ??= new JsonRpcTransportHandler(
        new DefaultRequestHandler(AgentCard.fromJSON(card), new InMemoryTaskStore(), echo),
      );
      const requestedVersion = req.headers.get("a2a-version") ?? "";
      const context = new ServerCallContext({ requestedVersion });
      const answer = await seen.rpc.handle(await req.text(), context);
      return Symbol.asyncIterator in answer ? sse(answer) : Response.json(answer);
    },
  });
  servers.push(server);
  return `http://127.0.0.1:${server.port}`;
}

describe("an agent built with the official A2A 1.0 kit", () => {
  const ask = (text: string) => ({ origin: vendor(), allowLoopback: true, skill: "echo", text });

  test("is found, and answers with a task or at once", async () => {
    const opts = ask("hi");
    const card = await discoverA2AAgentCard(opts.origin, opts);
    expect(card).toMatchObject({ ok: true, value: { name: "echo", url: `${opts.origin}/rpc/v1` } });
    const said = { state: "completed", message: "hello yourself", artifacts: [] };
    expect(await sendA2ATask(opts)).toMatchObject({ ok: true, value: { result: said } });
  });

  test("starts a task, says how it stands and cancels it", async () => {
    const opts = ask("wait");
    const sent = await sendA2ATask(opts);
    expect(sent).toMatchObject({
      ok: true,
      value: { result: { state: "working", message: "on it" } },
    });
    const { id } = (sent.ok ? sent.value.result : {}) as { id: string };
    const named = { ...opts, taskId: id };
    expect(await askA2ATask("tasks/get", named)).toMatchObject({
      ok: true,
      value: { result: { id, state: "working" } },
    });
    expect(await askA2ATask("tasks/cancel", named)).toMatchObject({
      ok: true,
      value: { result: { id, state: "canceled" } },
    });
    const other = await askA2ATask("tasks/get", { ...opts, taskId: "t9" });
    expect(other).toMatchObject({ ok: false, error: expect.stringContaining("not found") });
  });

  test("is followed to its result", async () => {
    const seen: unknown[] = [];
    const all = await streamA2ATask(ask("Check auth"), (e) => seen.push(e));
    expect(all).toEqual({ ok: true, value: seen as never });
    const told = seen as { event: string; data: { result: Record<string, unknown> } }[];
    expect(told.map((e) => [e.event, e.data.result.state])).toEqual([
      ["task.status", "working"],
      ["task.artifact", undefined],
      ["task.status", "completed"],
    ]);
    const report = { name: "report", mimeType: "application/json" };
    expect(told[1]?.data.result.artifacts).toEqual([
      { ...report, data: { text: "Check auth", skill: "echo" } },
    ]);
  });
});

test("the token goes to no other host than the one that was named", () => {
  const card = (url: string, protocolVersion = "1.0") => ({
    supportedInterfaces: [{ url, protocolBinding: "JSONRPC", protocolVersion }],
  });
  const at = (url: string, version?: string) => v1Endpoint(card(url, version), "https://a.example");
  expect(at("https://a.example/x")).toEqual({ ok: true, value: "https://a.example/x" });
  expect(at("https://b.example/x").ok).toBe(false);
  expect(at("nonsense").ok).toBe(false);
  expect(at("https://b.example/x", "0.3")).toEqual({ ok: true, value: null });
  expect(v1Endpoint(null, "https://a.example")).toEqual({ ok: true, value: null });
});
