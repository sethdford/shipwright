/** A local stand-in for the Messages API. What it answers is decided by `respond`. */

interface Block {
  readonly type: string;
  readonly text?: string;
  readonly tool_use_id?: string;
  readonly content?: unknown;
  readonly is_error?: boolean;
}
interface MessagesRequest {
  readonly model?: string;
  readonly stream?: boolean;
  readonly tools?: readonly unknown[];
  readonly messages?: readonly { readonly role: string; readonly content: string | Block[] }[];
}

/** One request from an agent: what it was asked, and what its commands gave since it was last asked. */
export interface ModelCall {
  readonly model: string;
  readonly prompt: string;
  readonly results: readonly string[];
  /** The outputs of commands that failed or were refused. */
  readonly errors: readonly string[];
  /** How many characters the agent sent for this one question: its rules, its tools and all that was said. */
  readonly sent: number;
}
interface Turn {
  readonly tokens?: { readonly input: number; readonly output: number };
}
/** Run a command, fill in an answer's form, finish with a text, fail like the real API, or never answer. */
export type ModelTurn =
  | (Turn & { readonly bash: string })
  | (Turn & { readonly form: Readonly<Record<string, unknown>> })
  | (Turn & { readonly text: string })
  | { readonly status: number }
  | { readonly hang: true };

/** What the agent calls its shell: `Bash` in Claude Code, `bash` in Pi. */
const shellIn = (req: MessagesRequest): string =>
  (req.tools ?? []).some((t) => (t as { name?: unknown }).name === "bash") ? "bash" : "Bash";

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
  const form = "form" in turn ? turn.form : undefined;
  const command = "bash" in turn ? turn.bash : undefined;
  const usesTool = form !== undefined || command !== undefined;
  const text = "text" in turn ? turn.text : "";
  const tokens = turn.tokens ?? ONE_EACH;
  const usage = { input_tokens: tokens.input, output_tokens: tokens.output };
  const input = form ?? { command, description: "scripted step" };
  const name = form ? "StructuredOutput" : shellIn(req);
  const tool = { type: "tool_use", id: `toolu_step_${index}`, name };
  const stop_reason = usesTool ? "tool_use" : "end_turn";
  const base = { id: `msg_${index}`, type: "message", role: "assistant", model: req.model, usage };
  const block = usesTool ? { ...tool, input } : { type: "text", text };
  if (!req.stream) {
    return Response.json({ ...base, content: [block], stop_reason, stop_sequence: null });
  }
  const start = { ...base, content: [], stop_reason: null, stop_sequence: null };
  const empty = usesTool ? { ...tool, input: {} } : { type: "text", text: "" };
  const delta = usesTool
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

type Messages = NonNullable<MessagesRequest["messages"]>;

const resultsIn = (messages: Messages): readonly Block[] =>
  messages
    .flatMap((m) => (typeof m.content === "string" ? [] : m.content))
    .filter((b) => b.type === "tool_result");

/** A build loop goes on in the same session, so the script starts again at each new question. */
export function callOf(req: MessagesRequest): ModelCall {
  const messages = req.messages ?? [];
  const asked = messages.findLastIndex((m) => m.role === "user" && resultsIn([m]).length === 0);
  const results = resultsIn(messages.slice(asked + 1));
  return {
    model: req.model ?? "",
    prompt: messages
      .filter((m) => m.role === "user")
      .map((m) => textOf(m.content))
      .join("\n"),
    results: results.map((b) => textOf(b.content)),
    errors: results.filter((b) => b.is_error).map((b) => textOf(b.content)),
    sent: JSON.stringify(req).length,
  };
}

const apiError = (status: number): Response =>
  Response.json(
    { type: "error", error: { type: "api_error", message: `scripted HTTP ${status}` } },
    // Real refusals (a bad key, no credit) tell the client not to try again.
    { status, headers: status < 429 ? { "x-should-retry": "false" } : {} },
  );

/** Starts the server. `respond` sees every agent request; side calls (titles) never reach it. */
export function startModel(respond: (call: ModelCall) => ModelTurn, hostname = "127.0.0.1") {
  /** What the account would be charged for: every answered request, side calls too. */
  const billed = { tokens: 0 };
  const bill = (req: MessagesRequest, turn: ModelTurn & Turn, index: number) => {
    const { input, output } = turn.tokens ?? ONE_EACH;
    billed.tokens += input + output;
    return answer(req, turn, index);
  };
  const server = Bun.serve({
    port: 0,
    hostname,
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
      // An id of its own for each step of the session, not only of this question.
      return bill(req, turn, resultsIn(req.messages ?? []).length);
    },
  });
  return { url: `http://${hostname}:${server.port}`, billed, stop: () => server.stop(true) };
}
