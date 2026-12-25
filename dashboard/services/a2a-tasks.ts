/**
 * `POST /a2a`: tasks from other agents, as JSON-RPC 2.0. A question that this factory can answer at
 * once is answered here. A task for the pipeline goes to `shipwright a2a task`, which files it as an
 * issue and reads its state from GitHub and from the runs.
 */
import { randomUUID } from "node:crypto";
import type { DaemonEvent } from "../types/index.js";
import { buildDashboardAgentCard, loadModelRoiSummary, PIPELINE_SKILL } from "./frontier.js";

const END_STATES = new Set(["completed", "canceled", "failed", "input-required"]);
const MAX_ANSWERS = 200;
const POLL_MS = 5_000;

export interface A2ATaskArtifact {
  readonly name: string;
  readonly mimeType: string;
  readonly data: unknown;
}

export interface A2ATaskRecord {
  readonly id: string;
  readonly skill: string;
  readonly state: string;
  readonly message?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly inputText: string;
  readonly artifacts: readonly A2ATaskArtifact[];
}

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
}

function readRpc(body: unknown): Rpc | null {
  if (!body || typeof body !== "object") return null;
  const { id, method, params } = body as Record<string, unknown>;
  return {
    id: typeof id === "string" || typeof id === "number" ? id : null,
    method: String(method),
    params: params && typeof params === "object" ? (params as Params) : {},
  };
}

function route({ method, params }: Rpc, env: A2AEnv): Promise<Answer> | Answer {
  if (method === "tasks/send" || method === "tasks/sendSubscribe") return send(params, env);
  if (method === "tasks/get") return find("show", params, env);
  if (method === "tasks/cancel") return find("cancel", params, env);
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
const statusOf = (a: Answer): number => ("error" in a ? (HTTP_STATUS[a.error.code] ?? 400) : 200);
const envelope = (id: Rpc["id"], a: Answer) => ({ jsonrpc: "2.0", id, ...a });

export async function dispatchA2ARpc(
  body: unknown,
  env: A2AEnv,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const rpc = readRpc(body);
  const said = rpc ? await answer(rpc, env) : fault(-32600, "Invalid JSON-RPC request");
  return { status: statusOf(said), payload: envelope(rpc?.id ?? null, said) };
}

/** Tells each change of a task until it has ended or waits for a person. */
async function follow(rpc: Rpc, first: A2ATaskRecord, env: A2AEnv, tell: (raw: string) => void, gone: AbortSignal) {
  const emit = (event: string, result: unknown) =>
    tell(`event: ${event}\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result })}\n\n`);
  let task = first;
  let told = "";
  while (!gone.aborted) {
    const final = END_STATES.has(task.state);
    const { id, state, message } = task;
    if (`${state} ${message}` !== told) emit("task.status", { id, state, message, final });
    told = `${state} ${message}`;
    if (final) return emit("task.artifact", { ...task, final: true });
    await new Promise((done) => setTimeout(done, env.pollMs ?? POLL_MS));
    // A comment, so that neither side takes a long build for a lost connection.
    tell(": still here\n\n");
    const next = await answer({ ...rpc, method: "tasks/get", params: { id } }, env);
    if ("result" in next) task = next.result;
  }
}

/** `tasks/sendSubscribe`: the same task as `tasks/send`, with its states as they come (SSE). */
export async function createA2AStreamResponse(
  body: unknown,
  env: A2AEnv,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const rpc = readRpc(body) ?? { id: null, method: "", params: {} };
  const said = await answer(rpc, env);
  if ("error" in said) return Response.json(envelope(rpc.id, said), { status: statusOf(said), headers: extraHeaders });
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
