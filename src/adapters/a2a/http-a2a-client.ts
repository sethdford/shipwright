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

/** Discovers an external agent's A2A v1.0 Agent Card from `/.well-known/agent.json`. */
export async function discoverA2AAgentCard(
  origin: string,
  opts: { allowLoopback?: boolean; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<Result<A2AAgentCard, string>> {
  const checked = validateA2AOrigin(origin, opts.allowLoopback);
  if (!checked.ok) return checked;
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`${checked.value.origin}/.well-known/agent.json`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    if (!res.ok) return err(`Agent Card discovery failed (HTTP ${res.status})`);
    return ok((await res.json()) as A2AAgentCard);
  } catch (e) {
    return err(`Agent Card discovery error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function buildRpcHeaders(opts: A2ATaskSendOptions, accept: string): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: accept };
  if (opts.fenceToken) headers["X-Shipwright-Fence-Token"] = opts.fenceToken;
  if (opts.maxBudgetUsd !== undefined) {
    headers["X-Shipwright-Max-Budget-Usd"] = String(opts.maxBudgetUsd);
  }
  return headers;
}

/** Sends a JSON-RPC 2.0 `tasks/send` request to an external A2A v1.0 agent. */
export async function sendA2ATask(
  opts: A2ATaskSendOptions,
): Promise<Result<Record<string, unknown>, string>> {
  const checked = validateA2AOrigin(opts.origin, opts.allowLoopback);
  if (!checked.ok) return checked;
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`${checked.value.origin}/a2a`, {
      method: "POST",
      headers: buildRpcHeaders(opts, "application/json"),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: opts.taskId ?? `sw-${Date.now()}`,
        method: "tasks/send",
        params: {
          id: opts.taskId,
          skill: opts.skill,
          message: { parts: [{ type: "text", text: opts.text }] },
        },
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    });
    if (!res.ok) return err(`A2A tasks/send failed (HTTP ${res.status})`);
    return ok((await res.json()) as Record<string, unknown>);
  } catch (e) {
    return err(`A2A tasks/send error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function parseSseEvents(raw: string): A2AStreamEvent[] {
  const events: A2AStreamEvent[] = [];
  for (const block of raw.split(/\n\n+/)) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    let event = "message";
    const dataParts: string[] = [];
    for (const line of lines) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataParts.push(line.slice(5).trim());
    }
    if (dataParts.length === 0) continue;
    const joined = dataParts.join("\n");
    try {
      events.push({ event, data: JSON.parse(joined) });
    } catch {
      events.push({ event, data: joined });
    }
  }
  return events;
}

/** Invokes `tasks/sendSubscribe` and collects SSE status/artifact frames from an A2A agent. */
export async function streamA2ATask(
  opts: A2ATaskSendOptions,
): Promise<Result<A2AStreamEvent[], string>> {
  const checked = validateA2AOrigin(opts.origin, opts.allowLoopback);
  if (!checked.ok) return checked;
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`${checked.value.origin}/a2a`, {
      method: "POST",
      headers: buildRpcHeaders(opts, "text/event-stream"),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: opts.taskId ?? `sw-stream-${Date.now()}`,
        method: "tasks/sendSubscribe",
        params: {
          id: opts.taskId,
          skill: opts.skill,
          message: { parts: [{ type: "text", text: opts.text }] },
        },
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    });
    if (!res.ok) return err(`A2A tasks/sendSubscribe failed (HTTP ${res.status})`);
    return ok(parseSseEvents(await res.text()));
  } catch (e) {
    return err(`A2A tasks/sendSubscribe error: ${e instanceof Error ? e.message : String(e)}`);
  }
}
