// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { type A2AEnv, clearA2ATasks, createA2AStreamResponse, dispatchA2ARpc } from "./a2a-tasks.js";
import { isAgentCall } from "./agent-access.js";

beforeEach(clearA2ATasks);

/** A factory whose pipeline answers with `states`, one after the other. */
function factory(states: readonly string[] = ["submitted"], over: Partial<A2AEnv> = {}) {
  const asked: (readonly string[])[] = [];
  const env: A2AEnv = {
    origin: "http://127.0.0.1:1",
    pollMs: 1,
    readEvents: () => [],
    checkSpec: async (text) => JSON.stringify({ verdict: "ready", text }),
    runTask: async (argv) => {
      const state = states[Math.min(asked.length, states.length - 1)];
      asked.push(argv);
      return JSON.stringify({ result: { id: "t1", state, artifacts: [] } });
    },
    ...over,
  };
  const rpc = (method: string, params: object = {}) =>
    dispatchA2ARpc({ jsonrpc: "2.0", id: 5, method, params }, env);
  return { asked, env, rpc };
}

const message = { parts: [{ type: "text", text: "Add x" }, { type: "data" }, null] };

describe("POST /a2a", () => {
  it("hands a pipeline task over, with the budget, and shows and cancels it there", async () => {
    const f = factory(["submitted"], { budgetUsd: "12.5" });
    const sent = await f.rpc("tasks/send", { id: "t1", message });
    expect(sent).toEqual({
      status: 200,
      payload: { jsonrpc: "2.0", id: 5, result: { id: "t1", state: "submitted", artifacts: [] } },
    });
    await f.rpc("tasks/get", { id: "t1" });
    await f.rpc("tasks/cancel", { id: "t1" });
    expect(f.asked).toEqual([
      ["accept", "--id=t1", "--text=Add x", "--budget=12.5"],
      ["show", "--id=t1"],
      ["cancel", "--id=t1"],
    ]);
  });

  it("answers a check at once and finds the answer again", async () => {
    const f = factory();
    const sent = await f.rpc("tasks/send", { id: "s1", skill: "spec-check", message });
    expect(sent.payload.result).toMatchObject({
      state: "completed",
      artifacts: [{ name: "spec-check", data: { verdict: "ready", text: "Add x" } }],
    });
    expect((await f.rpc("tasks/get", { id: "s1" })).payload).toEqual(sent.payload);
    expect((await f.rpc("tasks/cancel", { id: "s1" })).status).toBe(409);
    expect((await f.rpc("tasks/send", { skill: "spec-check" })).status).toBe(400);
    expect(f.asked).toEqual([]);
  });

  it("refuses what it cannot do instead of saying it is queued", async () => {
    const f = factory();
    const code = async (method: string, params?: object) => {
      const { status, payload } = await f.rpc(method, params);
      return [status, (payload.error as { code: number }).code];
    };
    expect(await code("tasks/send", { skill: "exploit-redteam", message })).toEqual([400, -32602]);
    expect(await code("tasks/send", { skill: "toString", message })).toEqual([400, -32602]);
    expect(await code("tasks/get")).toEqual([400, -32602]);
    expect(await code("tasks/paint")).toEqual([400, -32601]);
    expect((await dispatchA2ARpc("nonsense", f.env)).payload.id).toBeNull();
    const odd = factory([], { budgetUsd: "--text=x" });
    expect((await odd.rpc("tasks/send", { message })).status).toBe(400);
    expect([...f.asked, ...odd.asked]).toEqual([]);
  });

  it("says so when the pipeline refuses or cannot be reached", async () => {
    const missing = { error: { code: -32001, message: "Task not found: t9" } };
    const f = factory([], { runTask: async () => JSON.stringify(missing) });
    expect(await f.rpc("tasks/get", { id: "t9" })).toMatchObject({ status: 404, payload: missing });
    const down = factory([], { runTask: () => Promise.reject(new Error("GitHub is down")) });
    expect(await down.rpc("tasks/send", { message })).toMatchObject({
      status: 502,
      payload: { error: { code: -32603, message: "GitHub is down" } },
    });
  });

  it("streams each change of state once, until the task ends", async () => {
    const f = factory(["submitted", "submitted", "working", "working", "completed"]);
    const body = { id: 5, method: "tasks/sendSubscribe", params: { id: "t1", message } };
    const res = await createA2AStreamResponse(body, f.env);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    const told = [...text.matchAll(/event: ([\w.]+)\ndata: (.*)/g)].map(([, event, data]) => [
      event,
      JSON.parse(data ?? "").result.state,
    ]);
    expect(told).toEqual([
      ["task.status", "submitted"],
      ["task.status", "working"],
      ["task.status", "completed"],
      ["task.artifact", "completed"],
    ]);
    expect(f.asked.map(([what]) => what)).toEqual(["accept", "show", "show", "show", "show"]);
  });

  it("stops asking when the caller has gone, and refuses a stream like any other task", async () => {
    const f = factory(["working"]);
    const res = await createA2AStreamResponse({ method: "tasks/sendSubscribe", params: { message } }, f.env);
    await res.body?.cancel();
    await new Promise((done) => setTimeout(done, 20));
    const before = f.asked.length;
    await new Promise((done) => setTimeout(done, 20));
    expect(f.asked.length).toBe(before);
    const params = { skill: "nope", message };
    expect((await createA2AStreamResponse({ method: "tasks/sendSubscribe", params }, f.env)).status).toBe(400);
  });
});

it("lets an agent in with the token for agents, on its own routes only", () => {
  const call = (path: string, method: string, token?: string) =>
    isAgentCall(
      new Request(`http://x${path}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} }),
      "secret",
    );
  expect(call("/a2a", "POST", "secret")).toBe(true);
  expect(call("/.well-known/agent.json", "GET", "secret")).toBe(true);
  expect(call("/.well-known/agent-card.json", "GET", "secret")).toBe(true);
  expect(call("/a2a", "POST", "wrong")).toBe(false);
  expect(call("/a2a", "POST")).toBe(false);
  expect(call("/api/emergency-brake", "POST", "secret")).toBe(false);
  const unset = new Request("http://x/a2a", { method: "POST", headers: { authorization: "Bearer x" } });
  expect(isAgentCall(unset, "")).toBe(false);
});
