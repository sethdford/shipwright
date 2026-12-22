/** A local stand-in for the Messages API. What it answers is decided by `respond`. */

interface Block {
  readonly type: string;
  readonly text?: string;
  readonly tool_use_id?: string;
  readonly content?: unknown;
}
interface MessagesRequest {
  readonly model?: string;
  readonly stream?: boolean;
  readonly tools?: readonly unknown[];
  readonly messages?: readonly { readonly role: string; readonly content: string | Block[] }[];
}

/** One request from an agent: what it was asked, and the output of each command it ran so far. */
export interface ModelCall {
  readonly model: string;
  readonly prompt: string;
  readonly results: readonly string[];
}
interface Turn {
  readonly tokens?: { readonly input: number; readonly output: number };
}
/** Run a command, finish with a text, fail like the real API, or never answer. */
export type ModelTurn =
  | (Turn & { readonly bash: string })
  | (Turn & { readonly text: string })
  | { readonly status: number }
  | { readonly hang: true };

const ONE_EACH = { input: 1, output: 1 };

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c: { text?: string }) => c.text ?? "").join("\n");
};

const sse = (events: readonly { readonly type: string }[]): Response =>
  new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

function answer(req: MessagesRequest, turn: ModelTurn & Turn, index: number): Response {
  const command = "bash" in turn ? turn.bash : undefined;
  const text = "text" in turn ? turn.text : "";
  const tokens = turn.tokens ?? ONE_EACH;
  const usage = { input_tokens: tokens.input, output_tokens: tokens.output };
  const input = { command, description: "scripted step" };
  const tool = { type: "tool_use", id: `toolu_step_${index}`, name: "Bash" };
  const stop_reason = command ? "tool_use" : "end_turn";
  const base = { id: `msg_${index}`, type: "message", role: "assistant", model: req.model, usage };
  const block = command ? { ...tool, input } : { type: "text", text };
  if (!req.stream) {
    return Response.json({ ...base, content: [block], stop_reason, stop_sequence: null });
  }
  const start = { ...base, content: [], stop_reason: null, stop_sequence: null };
  const empty = command ? { ...tool, input: {} } : { type: "text", text: "" };
  const delta = command
    ? { type: "input_json_delta", partial_json: JSON.stringify(input) }
    : { type: "text_delta", text };
  const events = [
    { type: "message_start", message: start },
    { type: "content_block_start", index: 0, content_block: empty },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage },
    { type: "message_stop" },
  ];
  return sse(events);
}

function callOf(req: MessagesRequest): ModelCall {
  const messages = req.messages ?? [];
  const blocks = messages.flatMap((m) => (typeof m.content === "string" ? [] : m.content));
  return {
    model: req.model ?? "",
    prompt: messages
      .filter((m) => m.role === "user")
      .map((m) => textOf(m.content))
      .join("\n"),
    results: blocks.filter((b) => b.type === "tool_result").map((b) => textOf(b.content)),
  };
}

const apiError = (status: number): Response =>
  Response.json(
    { type: "error", error: { type: "api_error", message: `scripted HTTP ${status}` } },
    // Real refusals (a bad key, no credit) tell the client not to try again.
    { status, headers: status < 429 ? { "x-should-retry": "false" } : {} },
  );

/** Starts the server. `respond` sees every agent request; side calls (titles) never reach it. */
export function startModel(respond: (call: ModelCall) => ModelTurn) {
  /** What the account would be charged for: every answered request, side calls too. */
  const billed = { tokens: 0 };
  const bill = (req: MessagesRequest, turn: ModelTurn & Turn, index: number) => {
    const { input, output } = turn.tokens ?? ONE_EACH;
    billed.tokens += input + output;
    return answer(req, turn, index);
  };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname.endsWith("/count_tokens")) return Response.json({ input_tokens: 1 });
      if (!pathname.endsWith("/v1/messages")) return new Response("{}", { status: 404 });
      const req = (await request.json()) as MessagesRequest;
      // Side calls (titles, summaries) carry no tools and are not a step of the script.
      if (!req.tools?.length) return bill(req, { text: "done" }, 0);
      const call = callOf(req);
      const turn = respond(call);
      if ("hang" in turn) return new Promise<Response>(() => {});
      if ("status" in turn) return apiError(turn.status);
      return bill(req, turn, call.results.length);
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, billed, stop: () => server.stop(true) };
}
