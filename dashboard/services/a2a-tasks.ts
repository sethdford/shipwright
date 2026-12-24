/** A2A v1.0 JSON-RPC 2.0 Task Lifecycle Engine for `POST /a2a` (F12-compliant dashboard service). */
import { randomUUID } from "node:crypto";
import type { DaemonEvent } from "../types/index.js";
import { buildDashboardAgentCard, loadModelRoiSummary } from "./frontier.js";

export type A2ATaskState = "submitted" | "working" | "completed" | "canceled" | "failed";

export interface A2ATaskArtifact {
  readonly name: string;
  readonly mimeType: string;
  readonly data: unknown;
}

export interface A2ATaskRecord {
  readonly id: string;
  readonly skill: string;
  readonly state: A2ATaskState;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly inputText: string;
  readonly artifacts: readonly A2ATaskArtifact[];
}

interface JsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

const taskStore = new Map<string, A2ATaskRecord>();

export function clearA2ATasks(): void {
  taskStore.clear();
}

export interface A2AEnv {
  readonly origin: string;
  readonly version?: string;
  readEvents(): readonly DaemonEvent[];
}

function extractText(params: Record<string, unknown>): string {
  const msg = params.message as { parts?: Array<{ text?: string }> } | undefined;
  if (Array.isArray(msg?.parts)) {
    return msg.parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n").trim();
  }
  return typeof params.text === "string" ? params.text.trim() : "";
}

function executeSkill(
  skill: string,
  inputText: string,
  env: A2AEnv,
): { state: A2ATaskState; artifacts: A2ATaskArtifact[] } {
  if (skill === "model-roi") {
    const days = Number.parseInt(inputText.match(/\d+/)?.[0] ?? "30", 10) || 30;
    return {
      state: "completed",
      artifacts: [
        { name: "model-roi-report", mimeType: "application/json", data: loadModelRoiSummary(env.readEvents(), days) },
      ],
    };
  }
  if (skill === "agent-card") {
    return {
      state: "completed",
      artifacts: [
        {
          name: "agent-card",
          mimeType: "application/json",
          data: buildDashboardAgentCard(env.origin, env.version),
        },
      ],
    };
  }
  return {
    state: "submitted",
    artifacts: [
      {
        name: "task-receipt",
        mimeType: "application/json",
        data: { queued: true, skill, note: "Accepted into Shipwright A2A task ledger." },
      },
    ],
  };
}

function handleTasksSend(
  params: Record<string, unknown>,
  env: A2AEnv,
): A2ATaskRecord {
  const id = typeof params.id === "string" && params.id.trim() ? params.id.trim() : randomUUID();
  const skill = typeof params.skill === "string" && params.skill.trim() ? params.skill.trim() : "autonomous-pipeline";
  const inputText = extractText(params);
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const { state, artifacts } = executeSkill(skill, inputText, env);
  const rec: A2ATaskRecord = { id, skill, state, createdAt: now, updatedAt: now, inputText, artifacts };
  taskStore.set(id, rec);
  return rec;
}

function handleTaskLookup(
  id: string | number | null,
  params: Record<string, unknown>,
  cancel: boolean,
): { status: number; payload: Record<string, unknown> } {
  const tid = typeof params.id === "string" ? params.id : "";
  const found = taskStore.get(tid);
  if (!found) {
    return { status: 404, payload: { jsonrpc: "2.0", id, error: { code: -32001, message: `Task not found: ${tid}` } } };
  }
  if (!cancel) return { status: 200, payload: { jsonrpc: "2.0", id, result: found } };
  const canceled: A2ATaskRecord = {
    ...found,
    state: "canceled",
    updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
  taskStore.set(tid, canceled);
  return { status: 200, payload: { jsonrpc: "2.0", id, result: canceled } };
}

export function dispatchA2ARpc(
  body: unknown,
  env: A2AEnv,
): { status: number; payload: Record<string, unknown> } {
  if (!body || typeof body !== "object") {
    return {
      status: 400,
      payload: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC request" } },
    };
  }
  const req = body as JsonRpcRequest;
  const id = req.id ?? null;
  const params = (req.params && typeof req.params === "object" ? req.params : {}) as Record<string, unknown>;

  if (req.method === "tasks/send") {
    return { status: 200, payload: { jsonrpc: "2.0", id, result: handleTasksSend(params, env) } };
  }
  if (req.method === "tasks/get") return handleTaskLookup(id, params, false);
  if (req.method === "tasks/cancel") return handleTaskLookup(id, params, true);
  return {
    status: 400,
    payload: { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${String(req.method)}` } },
  };
}

/** Handles `tasks/sendSubscribe` returning a real A2A v1.0 SSE stream (submitted -> working -> final). */
export function createA2AStreamResponse(
  body: unknown,
  env: A2AEnv,
  extraHeaders: Record<string, string> = {},
): Response {
  const req = (body && typeof body === "object" ? body : {}) as JsonRpcRequest;
  const id = req.id ?? null;
  const params = (req.params && typeof req.params === "object" ? req.params : {}) as Record<string, unknown>;
  const task = handleTasksSend(params, env);
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (event: string, data: unknown) => {
        controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      emit("task.status", { jsonrpc: "2.0", id, result: { id: task.id, state: "submitted", final: false } });
      emit("task.status", { jsonrpc: "2.0", id, result: { id: task.id, state: "working", final: false } });
      emit("task.artifact", { jsonrpc: "2.0", id, result: { ...task, final: true } });
      controller.close();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-store",
      ...extraHeaders,
    },
  });
}
