import { err, ok, type Result } from "../../shared/kernel/result";
import { readV1Result, v1Endpoint, v1Request } from "./a2a-v1";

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

const says = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const bearer = (token?: string): Record<string, string> =>
  token ? { Authorization: `Bearer ${token}` } : {};

interface CallOptions {
  readonly allowLoopback?: boolean;
  readonly timeoutMs?: number;
  readonly token?: string;
  readonly fetchImpl?: typeof fetch;
}

/** The place of the card in A2A 1.0, and the one before it. */
const CARD_PATHS = ["agent-card.json", "agent.json"] as const;

/** Fetches an agent's card as it is. */
async function fetchCard(
  origin: string,
  opts: CallOptions,
  signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000),
): Promise<Result<unknown, string>> {
  const checked = validateA2AOrigin(origin, opts.allowLoopback);
  if (!checked.ok) return checked;
  let status = 0;
  try {
    for (const path of CARD_PATHS) {
      const res = await (opts.fetchImpl ?? fetch)(`${checked.value.origin}/.well-known/${path}`, {
        headers: { Accept: "application/json", ...bearer(opts.token) },
        redirect: "manual",
        signal,
      });
      if (res.ok) return ok(await res.json());
      status = res.status;
      if (status !== 404) break;
    }
    return err(`Agent Card discovery failed (HTTP ${status})`);
  } catch (e) {
    return err(`Agent Card discovery error: ${says(e)}`);
  }
}

/** Discovers an external agent by its Agent Card. A card of A2A 1.0 names its address as an interface. */
export async function discoverA2AAgentCard(
  origin: string,
  opts: CallOptions = {},
): Promise<Result<A2AAgentCard, string>> {
  const card = await fetchCard(origin, opts);
  if (!card.ok) return card;
  const found = card.value as A2AAgentCard & {
    readonly supportedInterfaces?: readonly { readonly url: string }[];
  };
  return ok({ ...found, url: found.url ?? found.supportedInterfaces?.[0]?.url ?? origin });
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
): Promise<Result<{ readonly res: Response; readonly v1: boolean }, string>> {
  const checked = validateA2AOrigin(opts.origin, opts.allowLoopback);
  if (!checked.ok) return checked;
  const { origin } = checked.value;
  // An agent without a card is asked in the older way, which needs none.
  const card = await fetchCard(origin, opts, signal);
  signal.throwIfAborted();
  const v1 = card.ok ? v1Endpoint(card.value, origin) : ok(null);
  if (!v1.ok) return v1;
  const message = { parts: [{ type: "text", text: opts.text }] };
  const older = { method, params: { id: opts.taskId, skill: opts.skill, message } };
  const headers = buildRpcHeaders(opts, accept);
  const res = await (opts.fetchImpl ?? fetch)(v1.value ?? `${origin}/a2a`, {
    method: "POST",
    headers: v1.value ? { ...headers, "A2A-Version": "1.0" } : headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: opts.taskId ?? `sw-${Date.now()}`,
      ...(v1.value ? v1Request(method, opts) : older),
    }),
    redirect: "manual",
    signal,
  });
  if (res.ok) return ok({ res, v1: v1.value !== null });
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
    const raw = await res.value.res.text();
    const why = faultIn(raw);
    if (why) return err(`A2A ${method} failed: ${why}`);
    const answer = JSON.parse(raw);
    return ok(res.value.v1 ? { ...answer, result: readV1Result(answer.result) } : answer);
  } catch (e) {
    return err(`A2A ${method} error: ${says(e)}`);
  }
}

/** Hands a task to an external agent, in A2A 1.0 when its card offers that. */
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

/** The events of a 1.0 stream, told as those of an older agent. A fault can come in the middle. */
async function readV1Stream(
  body: ReadableStream<Uint8Array>,
  heard: () => void,
  onEvent: (event: A2AStreamEvent) => void,
): Promise<Result<A2AStreamEvent[], string>> {
  const told: A2AStreamEvent[] = [];
  let fault: string | null = null;
  await readFrames(body, heard, ({ data }) => {
    const { result } = data as { result?: unknown };
    fault ??= faultIn(JSON.stringify(data));
    const tell = (event: string, said: object) => {
      told.push({ event, data: { ...(data as object), result: said } });
      onEvent(told.at(-1) as A2AStreamEvent);
    };
    const said = readV1Result(result);
    if (said && "state" in said) tell("task.status", said);
    // A task that is done at once comes with what it made.
    if (Array.isArray(said?.artifacts) && said.artifacts.length > 0) tell("task.artifact", said);
  });
  return fault ? err(`A2A stream failed: ${fault}`) : ok(told);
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
    const { body } = res.value.res;
    if (!body) return ok([]);
    return res.value.v1
      ? await readV1Stream(body, heard, onEvent)
      : ok(await readFrames(body, heard, onEvent));
  } catch (e) {
    return err(`A2A tasks/sendSubscribe error: ${says(e)}`);
  } finally {
    clearTimeout(timer);
  }
}
