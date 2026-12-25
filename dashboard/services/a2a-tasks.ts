/**
 * `POST /a2a`: tasks from other agents, as JSON-RPC 2.0. A question that this factory can answer at
 * once is answered here. A task for the pipeline goes to `shipwright a2a task`, which files it as an
 * issue and reads its state from GitHub and from the runs.
 */
import { randomUUID } from "node:crypto";
import type { A2ATaskRecord } from "../types/a2a.js";
import type { DaemonEvent } from "../types/index.js";
import { readV1Call, toV1Changes, toV1Task } from "./a2a-v1.js";
import { buildDashboardAgentCard, loadModelRoiSummary, PIPELINE_SKILL } from "./frontier.js";

const OVER: ReadonlySet<string> = new Set(["completed", "canceled", "failed"]);
const END_STATES = new Set([...OVER, "input-required"]);
const MAX_ANSWERS = 200;
const POLL_MS = 5_000;

interface Fault {
  readonly code: number;
  readonly message: string;
}
type Answer = { readonly result: A2ATaskRecord } | { readonly error: Fault };
type Params = Readonly<Record<string, unknown>>;

export interface A2AEnv {
  readonly origin: string;
  readonly version?: string;
  /** The most the caller pays for a task (`X-Shipwright-Max-Budget-Usd`). */
  readonly budgetUsd?: string | null;
  readonly pollMs?: number;
  readEvents(): readonly DaemonEvent[];
  /** Runs `shipwright a2a task …`. */
  runTask(argv: readonly string[]): Promise<string>;
  /** Runs `shipwright spec-check` on a text. */
  checkSpec(text: string): Promise<string>;
}

/** What was answered at once, so that `tasks/get` finds it again. */
const answered = new Map<string, A2ATaskRecord>();

export function clearA2ATasks(): void {
  answered.clear();
}

const fault = (code: number, message: string): Answer => ({ error: { code, message } });
const asText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function extractText(params: Params): string {
  const parts = (params.message as { parts?: unknown } | undefined)?.parts;
  if (!Array.isArray(parts)) return asText(params.text);
  return parts.map((p: { text?: unknown } | null) => asText(p?.text)).join("\n").trim();
}

type Skill = (text: string, env: A2AEnv) => Promise<unknown>;

const reportDays = (text: string): number => Number.parseInt(/\d+/.exec(text)?.[0] ?? "", 10) || 30;

const AT_ONCE: Readonly<Record<string, Skill>> = {
  "model-roi": async (text, env) => loadModelRoiSummary(env.readEvents(), reportDays(text)),
  "agent-card": async (_, env) => buildDashboardAgentCard(env.origin, env.version),
  "spec-check": async (text, env) => JSON.parse(await env.checkSpec(text)),
};

async function answerAtOnce(id: string, skill: string, text: string, run: Skill, env: A2AEnv): Promise<Answer> {
  if (skill === "spec-check" && text === "") return fault(-32602, "the message has no text to check");
  const at = new Date().toISOString();
  const artifacts = [{ name: skill, mimeType: "application/json", data: await run(text, env) }];
  const result = { id, skill, state: "completed", createdAt: at, updatedAt: at, inputText: text, artifacts };
  const [oldest] = answered.keys();
  if (answered.size >= MAX_ANSWERS && oldest !== undefined) answered.delete(oldest);
  answered.set(id, result);
  return { result };
}

const pipelineTask = async (env: A2AEnv, argv: readonly string[]): Promise<Answer> =>
  JSON.parse(await env.runTask(argv)) as Answer;

async function send(params: Params, env: A2AEnv): Promise<Answer> {
  if (params.continues) {
    return fault(-32004, "This agent takes no second message for a task. Send a new one without a taskId");
  }
  const id = asText(params.id) || randomUUID();
  const skill = asText(params.skill) || PIPELINE_SKILL;
  const text = extractText(params);
  const run = Object.hasOwn(AT_ONCE, skill) ? AT_ONCE[skill] : undefined;
  if (run) return answerAtOnce(id, skill, text, run, env);
  if (skill !== PIPELINE_SKILL) {
    const known = [PIPELINE_SKILL, ...Object.keys(AT_ONCE)].join(", ");
    return fault(-32602, `Unknown skill: ${skill.slice(0, 80)}. This agent has ${known}`);
  }
  const budget = env.budgetUsd ? [`--budget=${env.budgetUsd}`] : [];
  if (env.budgetUsd && !/^\d+(\.\d+)?$/.test(env.budgetUsd)) {
    return fault(-32602, "X-Shipwright-Max-Budget-Usd is not an amount");
  }
  return pipelineTask(env, ["accept", `--id=${id}`, `--text=${text}`, ...budget]);
}

async function find(method: "show" | "cancel", params: Params, env: A2AEnv): Promise<Answer> {
  const id = asText(params.id);
  const done = answered.get(id);
  if (done && method === "cancel") return fault(-32002, `Task ${id} cannot be canceled, it is completed`);
  if (done) return { result: done };
  return id ? pipelineTask(env, [method, `--id=${id}`]) : fault(-32602, "params.id is missing");
}

interface Rpc {
  readonly id: string | number | null;
  readonly method: string;
  readonly params: Params;
  /** Whether the caller speaks A2A 1.0, and so gets its answers in those words. */
  readonly v1: boolean;
}

function readRpc(body: unknown): Rpc | null {
  if (!body || typeof body !== "object") return null;
  const { id, method, params } = body as Record<string, unknown>;
  const call = {
    method: String(method),
    params: params && typeof params === "object" ? (params as Params) : {},
  };
  const v1 = readV1Call(call);
  return {
    id: typeof id === "string" || typeof id === "number" ? id : null,
    ...(v1 ?? call),
    v1: v1 !== null,
  };
}

function route({ method, params }: Rpc, env: A2AEnv): Promise<Answer> | Answer {
  if (method === "tasks/send" || method === "tasks/sendSubscribe") return send(params, env);
  if (method === "tasks/get" || method === "tasks/resubscribe") return find("show", params, env);
  if (method === "tasks/cancel") return find("cancel", params, env);
  if (method === "tasks/list") return fault(-32004, "This agent lists no tasks. Ask for one by its id");
  return fault(-32601, `Method not found: ${method.slice(0, 80)}`);
}

async function answer(rpc: Rpc, env: A2AEnv): Promise<Answer> {
  try {
    return await route(rpc, env);
  } catch (e) {
    return fault(-32603, e instanceof Error ? e.message : String(e));
  }
}

const HTTP_STATUS: Readonly<Record<number, number>> = { [-32001]: 404, [-32002]: 409, [-32000]: 409, [-32603]: 502 };
/** In 1.0 the JSON says what went wrong, and HTTP only that there is an answer. */
const statusOf = (a: Answer, v1 = false): number =>
  "error" in a && !v1 ? (HTTP_STATUS[a.error.code] ?? 400) : 200;

function envelope({ id, method, v1 }: Pick<Rpc, "id" | "method" | "v1">, a: Answer) {
  if (!v1 || "error" in a) return { jsonrpc: "2.0", id, ...a };
  const task = toV1Task(a.result);
  return { jsonrpc: "2.0", id, result: method === "tasks/send" ? { task } : task };
}

/** Whether the caller wants to hear of each change. */
export const wantsStream = (body: unknown): boolean =>
  ["tasks/sendSubscribe", "tasks/resubscribe"].includes(readRpc(body)?.method ?? "");

export async function dispatchA2ARpc(
  body: unknown,
  env: A2AEnv,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const rpc = readRpc(body);
  if (!rpc) {
    const invalid = fault(-32600, "Invalid JSON-RPC request");
    return { status: 400, payload: envelope({ id: null, method: "", v1: false }, invalid) };
  }
  const said = await answer(rpc, env);
  return { status: statusOf(said, rpc.v1), payload: envelope(rpc, said) };
}

/** Tells each change of a task until it has ended or waits for a person. */
async function follow(rpc: Rpc, first: A2ATaskRecord, env: A2AEnv, tell: (raw: string) => void, gone: AbortSignal) {
  const say = (result: unknown, event = "") =>
    tell(`${event}data: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result })}\n\n`);
  const tellChange = (task: A2ATaskRecord, final: boolean) => {
    if (rpc.v1) for (const change of toV1Changes(task, final)) say(change);
    else {
      const { id, state, message } = task;
      say({ id, state, message, final }, "event: task.status\n");
      if (final) say({ ...task, final }, "event: task.artifact\n");
    }
  };
  let task = first;
  let told = "";
  if (rpc.v1) {
    say({ task: toV1Task(first) });
    told = `${first.state} ${first.message}`;
  }
  while (!gone.aborted) {
    const final = END_STATES.has(task.state);
    const { id, state, message } = task;
    if (`${state} ${message}` !== told) tellChange(task, final);
    told = `${state} ${message}`;
    if (final) return;
    await new Promise((done) => setTimeout(done, env.pollMs ?? POLL_MS));
    // A comment, so that neither side takes a long build for a lost connection.
    tell(": still here\n\n");
    const next = await answer({ ...rpc, method: "tasks/get", params: { id } }, env);
    if ("result" in next) task = next.result;
  }
}

/** The same task as without a stream, with its states as they come (SSE). */
export async function createA2AStreamResponse(
  body: unknown,
  env: A2AEnv,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const rpc = readRpc(body) ?? { id: null, method: "", params: {}, v1: false };
  const found = await answer(rpc, env);
  const over = rpc.method === "tasks/resubscribe" && "result" in found && OVER.has(found.result.state);
  const said = over ? fault(-32004, "The task has ended. Ask for it instead") : found;
  if ("error" in said) return Response.json(envelope(rpc, said), { status: statusOf(said, rpc.v1), headers: extraHeaders });
  const enc = new TextEncoder();
  const gone = new AbortController();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const tell = (raw: string) => {
        if (!gone.signal.aborted) controller.enqueue(enc.encode(raw));
      };
      follow(rpc, said.result, env, tell, gone.signal)
        .then(() => gone.signal.aborted || controller.close())
        .catch((e: unknown) => controller.error(e));
    },
    cancel: () => gone.abort(),
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-store", ...extraHeaders },
  });
}
