// @vitest-environment node
import { Role, type Task, TaskState } from "@a2a-js/sdk";
import { type Client, ClientFactory, DefaultAgentCardResolver, JsonRpcTransportFactory } from "@a2a-js/sdk/client";
import { beforeEach, describe, expect, it } from "vitest";
import { handleFrontierRoute } from "../routes/frontier.js";
import { clearA2ATasks } from "./a2a-tasks.js";

beforeEach(clearA2ATasks);

const ORIGIN = "http://factory.test";
const AT = "2026-12-25T10:00:00Z";

/** The official A2A client, talking to a factory whose pipeline answers with `states` in turn. */
async function connect(states: readonly string[]): Promise<{ client: Client; asked: (readonly string[])[] }> {
  const asked: (readonly string[])[] = [];
  const a2a = {
    pollMs: 1,
    checkSpec: async (text: string) => JSON.stringify({ verdict: "ready", text }),
    runTask: async (argv: readonly string[]) => {
      const state = states[Math.min(asked.length, states.length - 1)];
      asked.push(argv);
      if (state === "missing") return JSON.stringify({ error: { code: -32001, message: "Task not found" } });
      const id = argv.find((a) => a.startsWith("--id="))?.slice(5);
      const pr = { name: "pull-request", mimeType: "text/uri-list", data: "https://github.com/acme/calc/pull/2" };
      const artifacts = state === "completed" ? [pr] : [];
      return JSON.stringify({ result: { id, state, message: `now ${state}`, updatedAt: AT, artifacts } });
    },
  };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const env = { home: "/nowhere", version: "1.2.3", a2a, readEvents: () => [] };
    return (await handleFrontierRoute(req, new URL(req.url), env)) ?? new Response("", { status: 404 });
  }) as typeof fetch;
  const factory = new ClientFactory({
    transports: [new JsonRpcTransportFactory({ fetchImpl })],
    cardResolver: new DefaultAgentCardResolver({ fetchImpl }),
  });
  return { client: await factory.createFromUrl(ORIGIN), asked };
}

const saying = (text: string, over: object = {}) => ({
  tenant: "",
  configuration: undefined,
  metadata: undefined,
  message: {
    messageId: "m1",
    contextId: "",
    taskId: "",
    role: Role.ROLE_USER,
    parts: [{ content: { $case: "text" as const, value: text }, metadata: undefined, filename: "", mediaType: "" }],
    metadata: undefined,
    extensions: [],
    referenceTaskIds: [],
    ...over,
  },
});
const byId = { tenant: "", id: "m1", historyLength: undefined, metadata: undefined };

describe("the official A2A 1.0 client", () => {
  it("reads the card", async () => {
    const { client } = await connect(["submitted"]);
    const card = await client.getAgentCard();
    expect(card.supportedInterfaces[0]).toMatchObject({ url: `${ORIGIN}/a2a`, protocolVersion: "1.0" });
    expect(card.skills.map((s) => s.id)).toContain("autonomous-pipeline");
    expect(Object.keys(card.securitySchemes)).toEqual(["bearer"]);
  });

  it("sends a task, asks for it and cancels it", async () => {
    const { client, asked } = await connect(["submitted", "completed", "canceled"]);
    const sent = (await client.sendMessage(saying("Add x"))) as Task;
    expect(sent).toMatchObject({ id: "m1", contextId: "m1", status: { state: TaskState.TASK_STATE_SUBMITTED } });
    const done = await client.getTask(byId);
    expect(done.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(done.artifacts[0]?.parts[0]?.content).toEqual({
      $case: "text",
      value: "https://github.com/acme/calc/pull/2",
    });
    expect((await client.cancelTask(byId)).status?.state).toBe(TaskState.TASK_STATE_CANCELED);
    expect(asked).toEqual([
      ["accept", "--id=m1", "--text=Add x"],
      ["show", "--id=m1"],
      ["cancel", "--id=m1"],
    ]);
  });

  it("names another skill in the metadata and gets its data", async () => {
    const { client } = await connect([]);
    const task = (await client.sendMessage(saying("Must be fast", { metadata: { skill: "spec-check" } }))) as Task;
    expect(task.artifacts[0]?.parts[0]?.content).toEqual({
      $case: "data",
      value: { verdict: "ready", text: "Must be fast" },
    });
  });

  it("follows a task to its end, and a task that is there already", async () => {
    const { client } = await connect(["submitted", "submitted", "working", "input-required"]);
    const told: unknown[] = [];
    for await (const { payload } of client.sendMessageStream(saying("Add x"))) {
      if (payload?.$case === "task" || payload?.$case === "statusUpdate") told.push(payload.value.status?.state);
    }
    const { TASK_STATE_SUBMITTED, TASK_STATE_WORKING, TASK_STATE_INPUT_REQUIRED } = TaskState;
    expect(told).toEqual([TASK_STATE_SUBMITTED, TASK_STATE_WORKING, TASK_STATE_INPUT_REQUIRED]);
    const again = await connect(["working", "completed"]);
    const kinds: unknown[] = [];
    for await (const { payload } of again.client.resubscribeTask({ tenant: "", id: "m1" })) kinds.push(payload?.$case);
    expect(kinds).toEqual(["task", "artifactUpdate", "statusUpdate"]);
  });

  it("cannot follow a task that has ended, nor list tasks", async () => {
    const { client } = await connect(["completed"]);
    const events = client.resubscribeTask({ tenant: "", id: "m1" });
    await expect(events.next()).rejects.toThrow(/has ended/);
    const all = { tenant: "", contextId: "", pageToken: "", status: 0, statusTimestampAfter: undefined };
    await expect(client.listTasks(all)).rejects.toThrow(/lists no tasks/);
  });

  it("is told what this agent cannot do", async () => {
    const { client } = await connect(["missing"]);
    await expect(client.getTask(byId)).rejects.toThrow(/not found/i);
    await expect(client.sendMessage(saying("more", { taskId: "m0" }))).rejects.toThrow(/no second message/);
    const paint = client.sendMessage(saying("x", { metadata: { skill: "paint" } }));
    await expect(paint).rejects.toThrow(/Unknown skill: paint/);
  });
});
