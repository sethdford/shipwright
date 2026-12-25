/**
 * A2A 1.0 for the outbound client (https://a2a-protocol.org/v1.0.0/specification/): which agents speak
 * it, how a request looks, and its answers in the form that `shipwright a2a` prints for every agent.
 */
import { randomUUID } from "node:crypto";
import { err, ok, type Result } from "../../shared/kernel/result";

type Fields = Readonly<Record<string, unknown>>;

const fields = (value: unknown): Fields =>
  value && typeof value === "object" ? (value as Fields) : {};
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const METHODS: Readonly<Record<string, string>> = {
  "tasks/send": "SendMessage",
  "tasks/sendSubscribe": "SendStreamingMessage",
  "tasks/get": "GetTask",
  "tasks/cancel": "CancelTask",
};

/**
 * Where an agent takes 1.0 as JSON-RPC, or null when its card offers none. An address on another host
 * is refused, because the token was given for this one.
 */
export function v1Endpoint(card: unknown, origin: string): Result<string | null, string> {
  const offers = list(fields(card).supportedInterfaces).map(fields);
  const offer = offers.find(
    (o) => o.protocolBinding === "JSONRPC" && String(o.protocolVersion).startsWith("1."),
  );
  if (!offer) return ok(null);
  const url = URL.canParse(String(offer.url)) ? new URL(String(offer.url)) : null;
  if (url?.origin === origin) return ok(url.href);
  return err(`The agent at ${origin} takes its tasks at ${String(offer.url)}: name that host`);
}

export interface V1Asked {
  readonly skill: string;
  readonly text: string;
  readonly taskId?: string;
}

/** The method and the parameters of a request that is known by its older name. */
export function v1Request(method: string, { skill, text, taskId }: V1Asked) {
  const name = METHODS[method] ?? method;
  if (!name.startsWith("Send")) return { method: name, params: { id: taskId } };
  const message = {
    messageId: taskId ?? randomUUID(),
    role: "ROLE_USER",
    parts: [{ text }],
    metadata: { skill },
  };
  // Work can take hours, so nobody should hold the connection until it is done.
  return { method: name, params: { message, configuration: { returnImmediately: true } } };
}

const textOf = (message: unknown): string =>
  list(fields(message).parts)
    .map((p) => fields(p).text)
    .filter((t) => typeof t === "string")
    .join("\n");

function stateOf(status: unknown) {
  const { state, message } = fields(status);
  const name = String(state ?? "unknown")
    .replace(/^TASK_STATE_/, "")
    .toLowerCase()
    .replaceAll("_", "-");
  const said = textOf(message);
  return { state: name, ...(said ? { message: said } : {}) };
}

function artifactOf(raw: unknown) {
  const { artifactId, name, parts } = fields(raw);
  const [first] = list(parts).map(fields);
  const data = first?.data ?? first?.text ?? first?.url ?? first?.raw;
  return { name: name || artifactId, mimeType: first?.mediaType || "text/plain", data };
}

const taskOf = (raw: unknown) => {
  const { id, status, artifacts } = fields(raw);
  return { id, ...stateOf(status), artifacts: list(artifacts).map(artifactOf) };
};

/** What an answer or one event of a stream says, or null for an event of a kind not known here. */
export function readV1Result(result: unknown): Fields | null {
  const { task, message, statusUpdate, artifactUpdate, status } = fields(result);
  if (task) return taskOf(task);
  if (status) return taskOf(result);
  // An agent may answer at once, without a task.
  if (message) {
    return {
      id: fields(message).messageId,
      state: "completed",
      message: textOf(message),
      artifacts: [],
    };
  }
  if (statusUpdate) {
    return { id: fields(statusUpdate).taskId, ...stateOf(fields(statusUpdate).status) };
  }
  if (!artifactUpdate) return null;
  const { taskId, artifact } = fields(artifactUpdate);
  return { id: taskId, artifacts: [artifactOf(artifact)] };
}
