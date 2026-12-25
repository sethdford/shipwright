/**
 * A2A 1.0 as other vendors' agents speak it: its method names, its tasks and its agent card
 * (https://a2a-protocol.org/v1.0.0/specification/). `a2a-tasks.ts` does the work.
 */
import type { A2ATaskRecord } from "../types/a2a.js";
import { buildDashboardAgentCard } from "./frontier.js";

/** The method of 1.0, and what it is called inside, which is also its name for older callers. */
const METHODS: Readonly<Record<string, string>> = {
  SendMessage: "tasks/send",
  SendStreamingMessage: "tasks/sendSubscribe",
  SubscribeToTask: "tasks/resubscribe",
  GetTask: "tasks/get",
  CancelTask: "tasks/cancel",
  ListTasks: "tasks/list",
};

export interface Call {
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
}

const asObject = (value: unknown): Readonly<Record<string, unknown>> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

/**
 * The same call as an older caller would make it, or null when it is not one of 1.0. A message is named
 * by its sender, so its name also names the task: sent twice, it is still one task.
 */
export function readV1Call({ method, params }: Call): Call | null {
  if (!Object.hasOwn(METHODS, method)) return null;
  const inside = METHODS[method] ?? "";
  if (!method.startsWith("Send")) return { method: inside, params: { id: params.id } };
  const message = asObject(params.message);
  const skill = asObject(message.metadata).skill ?? asObject(params.metadata).skill;
  return { method: inside, params: { id: message.messageId, skill, message, continues: message.taskId } };
}

const statusOf = ({ id, state, message, updatedAt }: A2ATaskRecord) => ({
  state: `TASK_STATE_${state.replaceAll("-", "_").toUpperCase()}`,
  timestamp: new Date(updatedAt).toISOString(),
  ...(message ? { message: { messageId: `${id}-status`, role: "ROLE_AGENT", parts: [{ text: message }] } } : {}),
});

const artifactsOf = ({ artifacts }: A2ATaskRecord) =>
  artifacts.map(({ name, mimeType, data }, i) => ({
    artifactId: `${name}-${i + 1}`,
    name,
    parts: [typeof data === "string" ? { text: data, mediaType: mimeType } : { data, mediaType: mimeType }],
  }));

export const toV1Task = (task: A2ATaskRecord) => ({
  id: task.id,
  // Every task is a conversation of its own.
  contextId: task.id,
  status: statusOf(task),
  artifacts: artifactsOf(task),
});

/** The events that tell a change of a task: what it made comes before its last state. */
export function toV1Changes(task: A2ATaskRecord, final: boolean): readonly object[] {
  const of = { taskId: task.id, contextId: task.id };
  const made = final ? artifactsOf(task) : [];
  return [
    ...made.map((artifact) => ({ artifactUpdate: { ...of, artifact, append: false, lastChunk: true } })),
    { statusUpdate: { ...of, status: statusOf(task) } },
  ];
}

/** Holds only what 1.0 defines, because strict readers refuse a card with anything else. */
export function buildV1AgentCard(origin: string, version?: string) {
  const card = buildDashboardAgentCard(origin, version);
  return {
    name: card.name,
    description: card.description,
    supportedInterfaces: [{ url: card.rpcEndpoint, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
    provider: card.provider,
    version: card.version,
    capabilities: { streaming: true, pushNotifications: false, extendedAgentCard: false },
    securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: "Bearer" } } },
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
    defaultInputModes: card.defaultInputModes,
    defaultOutputModes: card.defaultOutputModes,
    skills: card.skills.map((s) => ({
      ...s,
      description: `${s.name}. Ask for it with "skill": "${s.id}" in the metadata of the message.`,
    })),
  };
}
