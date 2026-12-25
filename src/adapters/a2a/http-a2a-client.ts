import { err, ok, type Result } from "../../shared/kernel/result";

export interface A2AAgentCard {
  readonly name: string;
  readonly url: string;
  readonly version: string;
  readonly skills?: readonly { readonly id: string; readonly name: string }[];
}

export interface A2ATaskSendOptions {
  readonly origin: string;
  readonly skill: string;
  readonly text: string;
  readonly taskId?: string;
  readonly fenceToken?: string;
  readonly maxBudgetUsd?: number;
  /** Sent as `Authorization: Bearer`, for an agent that asks who calls. */
  readonly token?: string;
  readonly timeoutMs?: number;
  readonly allowLoopback?: boolean;
  readonly fetchImpl?: typeof fetch;
}

export interface A2AStreamEvent {
  readonly event: string;
  readonly data: unknown;
}

const BLOCKED_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "0.0.0.0"]);

export function validateA2AOrigin(origin: string, allowLoopback = false): Result<URL, string> {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return err(`Invalid A2A origin URL: ${origin}`);
  }
  if (parsed.protocol !== "https:" && !(allowLoopback && parsed.protocol === "http:")) {
    return err(`Unsupported A2A protocol: ${parsed.protocol} (use https)`);
  }
  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_HOSTS.has(host)) return err(`Blocked metadata/link-local host: ${host}`);
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (isLoopback && !allowLoopback) {
    return err(`Loopback A2A origin requires allowLoopback=true: ${host}`);
  }
  return ok(parsed);
}

const bearer = (token?: string): Record<string, string> =>
  token ? { Authorization: `Bearer ${token}` } : {};

/** Discovers an external agent's A2A v1.0 Agent Card from `/.well-known/agent.json`. */
export async function discoverA2AAgentCard(
  origin: string,
  opts: {
    allowLoopback?: boolean;
    timeoutMs?: number;
    token?: string;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<Result<A2AAgentCard, string>> {
  const checked = validateA2AOrigin(origin, opts.allowLoopback);
  if (!checked.ok) return checked;
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`${checked.value.origin}/.well-known/agent.json`, {
      headers: { Accept: "application/json", ...bearer(opts.token) },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    if (!res.ok) return err(`Agent Card discovery failed (HTTP ${res.status})`);
    return ok((await res.json()) as A2AAgentCard);
  } catch (e) {
    return err(`Agent Card discovery error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function buildRpcHeaders(opts: A2ATaskSendOptions, accept: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: accept,
    ...bearer(opts.token),
  };
  if (opts.fenceToken) headers["X-Shipwright-Fence-Token"] = opts.fenceToken;
  if (opts.maxBudgetUsd !== undefined) {
    headers["X-Shipwright-Max-Budget-Usd"] = String(opts.maxBudgetUsd);
  }
  return headers;
}

type RpcMethod = "tasks/send" | "tasks/sendSubscribe" | "tasks/get" | "tasks/cancel";

const says = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What the other agent says went wrong, from the body of its answer. */
function faultIn(raw: string): string | null {
  try {
    const { error } = JSON.parse(raw) as { error?: { message?: unknown } | string };
    if (typeof error === "string") return error;
    return typeof error?.message === "string" ? error.message : null;
  } catch {
    return null;
  }
}

/** Posts one JSON-RPC 2.0 request; the caller reads the body of a good answer. */
async function post(
  method: RpcMethod,
  opts: A2ATaskSendOptions,
  accept: string,
  signal: AbortSignal,
): Promise<Result<Response, string>> {
  const checked = validateA2AOrigin(opts.origin, opts.allowLoopback);
  if (!checked.ok) return checked;
  const message = { parts: [{ type: "text", text: opts.text }] };
  const res = await (opts.fetchImpl ?? fetch)(`${checked.value.origin}/a2a`, {
    method: "POST",
    headers: buildRpcHeaders(opts, accept),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: opts.taskId ?? `sw-${Date.now()}`,
      method,
      params: { id: opts.taskId, skill: opts.skill, message },
    }),
    redirect: "manual",
    signal,
  });
  if (res.ok) return ok(res);
  const why = faultIn(await res.text());
  const what = `A2A ${method} failed (HTTP ${res.status})`;
  return err(why ? `${what}: ${why}` : what);
}

async function call(
  method: RpcMethod,
  opts: A2ATaskSendOptions,
): Promise<Result<Record<string, unknown>, string>> {
  try {
    const signal = AbortSignal.timeout(opts.timeoutMs ?? 30_000);
    const res = await post(method, opts, "application/json", signal);
    if (!res.ok) return res;
    const raw = await res.value.text();
    const why = faultIn(raw);
    return why ? err(`A2A ${method} failed: ${why}`) : ok(JSON.parse(raw));
  } catch (e) {
    return err(`A2A ${method} error: ${says(e)}`);
  }
}

/** Sends a JSON-RPC 2.0 `tasks/send` request to an external A2A v1.0 agent. */
export const sendA2ATask = (opts: A2ATaskSendOptions) => call("tasks/send", opts);

/** Asks how a task stands, or withdraws it. */
export const askA2ATask = (
  method: "tasks/get" | "tasks/cancel",
  opts: Omit<A2ATaskSendOptions, "skill" | "text">,
) => call(method, { ...opts, skill: "", text: "" });

function parseSseBlock(block: string): A2AStreamEvent | null {
  const lines = block.split("\n").map((l) => l.trim());
  const field = (name: string) =>
    lines.filter((l) => l.startsWith(name)).map((l) => l.slice(name.length).trim());
  const data = field("data:").join("\n");
  if (data === "") return null;
  const event = field("event:").at(-1) ?? "message";
  try {
    return { event, data: JSON.parse(data) };
  } catch {
    return { event, data };
  }
}

/** The events in `raw`; comments, which only keep the connection open, are none. */
export const parseSseEvents = (raw: string): A2AStreamEvent[] =>
  raw.split(/\n\n+/).flatMap((block) => parseSseBlock(block) ?? []);

async function readFrames(
  body: ReadableStream<Uint8Array>,
  heard: () => void,
  onEvent: (event: A2AStreamEvent) => void,
): Promise<A2AStreamEvent[]> {
  const events: A2AStreamEvent[] = [];
  const decoder = new TextDecoder();
  let rest = "";
  const take = (raw: string) => {
    for (const event of parseSseEvents(raw)) {
      events.push(event);
      onEvent(event);
    }
  };
  for await (const chunk of body) {
    heard();
    rest += decoder.decode(chunk, { stream: true }).replaceAll("\r\n", "\n");
    const end = rest.lastIndexOf("\n\n");
    if (end < 0) continue;
    take(rest.slice(0, end));
    rest = rest.slice(end + 2);
  }
  take(rest);
  return events;
}

/**
 * Invokes `tasks/sendSubscribe` and collects its status and artifact frames. A task may take hours,
 * so only silence ends the wait: `timeoutMs` counts from the last sign of life.
 */
export async function streamA2ATask(
  opts: A2ATaskSendOptions,
  onEvent: (event: A2AStreamEvent) => void = () => {},
): Promise<Result<A2AStreamEvent[], string>> {
  const quiet = new AbortController();
  const giveUp = () => quiet.abort(new Error("the agent went silent"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(timer);
    timer = setTimeout(giveUp, opts.timeoutMs ?? 60_000);
  };
  heard();
  try {
    const res = await post("tasks/sendSubscribe", opts, "text/event-stream", quiet.signal);
    if (!res.ok) return res;
    return ok(res.value.body ? await readFrames(res.value.body, heard, onEvent) : []);
  } catch (e) {
    return err(`A2A tasks/sendSubscribe error: ${says(e)}`);
  } finally {
    clearTimeout(timer);
  }
}
