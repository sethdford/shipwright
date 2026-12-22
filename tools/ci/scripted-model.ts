/** A stand-in for the Messages API: asks for each Bash command in turn, then answers "done". */

interface Block {
  readonly type: string;
  readonly tool_use_id?: string;
  readonly content?: unknown;
}
interface MessagesRequest {
  readonly model?: string;
  readonly stream?: boolean;
  readonly tools?: readonly unknown[];
  readonly messages?: readonly { readonly content: string | readonly Block[] }[];
}

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((c: { text?: string }) => c.text ?? "").join("\n")
      : "";

const sse = (events: readonly { type: string }[]): Response =>
  new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

function reply(req: MessagesRequest, command: string | undefined, index: number): Response {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const input = { command, description: "sandbox probe" };
  const tool = { type: "tool_use", id: `toolu_probe_${index}`, name: "Bash" };
  const stop_reason = command ? "tool_use" : "end_turn";
  const base = { id: `msg_${index}`, type: "message", role: "assistant", model: req.model, usage };
  const block = command ? { ...tool, input } : { type: "text", text: "done" };
  if (!req.stream)
    return Response.json({ ...base, content: [block], stop_reason, stop_sequence: null });
  const empty = command ? { ...tool, input: {} } : { type: "text", text: "" };
  const delta = command
    ? { type: "input_json_delta", partial_json: JSON.stringify(input) }
    : { type: "text_delta", text: "done" };
  return sse([
    {
      type: "message_start",
      message: { ...base, content: [], stop_reason: null, stop_sequence: null },
    },
    { type: "content_block_start", index: 0, content_block: empty },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage },
    { type: "message_stop" },
  ] as { type: string }[]);
}

export function startScriptedModel(commands: readonly string[]) {
  const results: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname.endsWith("/count_tokens")) return Response.json({ input_tokens: 1 });
      if (!pathname.endsWith("/v1/messages")) return new Response("{}", { status: 404 });
      const req = (await request.json()) as MessagesRequest;
      // Side calls (titles, summaries) carry no tools and are not a step of the script.
      if (!req.tools?.length) return reply(req, undefined, 0);
      const blocks = (req.messages ?? []).flatMap((m) =>
        typeof m.content === "string" ? [] : m.content,
      );
      const done = blocks.filter((b) => b.type === "tool_result");
      for (const b of done) {
        results[Number(b.tool_use_id?.split("_").pop())] = textOf(b.content);
      }
      return reply(req, commands[done.length], done.length);
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, results, stop: () => server.stop(true) };
}
