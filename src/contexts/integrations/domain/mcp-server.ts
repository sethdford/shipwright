export interface McpToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export interface McpJsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

export interface McpJsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

export type McpToolHandler = (args: Record<string, unknown>) => Promise<unknown> | unknown;

export const SHIPWRIGHT_MCP_PROTOCOL_VERSION = "2025-03-26";
export const SHIPWRIGHT_MCP_SERVER_INFO = {
  name: "shipwright-mcp",
  version: "4.1.0",
} as const;

export const SHIPWRIGHT_MCP_TOOLS: readonly McpToolSpec[] = [
  {
    name: "shipwright_model_route",
    description:
      "Select the highest-ROI provider and model for a pipeline stage and complexity tier.",
    inputSchema: {
      type: "object",
      properties: {
        stage: { type: "string", enum: ["triage", "plan", "build", "test", "review", "redteam"] },
        tier: { type: "string", enum: ["S", "M", "L", "XL"] },
        providers: { type: "array", items: { type: "string" } },
      },
      required: ["stage"],
    },
  },
  {
    name: "shipwright_cross_family_review_plan",
    description: "Select an independent model family to adversarially review a candidate patch.",
    inputSchema: {
      type: "object",
      properties: {
        authorProvider: { type: "string", enum: ["anthropic", "openai", "google", "local"] },
        providers: { type: "array", items: { type: "string" } },
      },
      required: ["authorProvider"],
    },
  },
  {
    name: "shipwright_spec_check",
    description:
      "Evaluate a specification document for ambiguity, unresolved placeholders, and testable criteria.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
  },
  {
    name: "shipwright_trust_tier",
    description: "Classify diff paths into Shipwright SLSA/in-toto risk tiers (T0-T3).",
    inputSchema: {
      type: "object",
      properties: { files: { type: "array", items: { type: "string" } } },
      required: ["files"],
    },
  },
  {
    name: "shipwright_redteam_scan",
    description:
      "Run static adversarial pattern scan on a unified diff before exploit-gated PoC verification.",
    inputSchema: {
      type: "object",
      properties: { diff: { type: "string" } },
      required: ["diff"],
    },
  },
];

function okRpc(id: string | number | null, result: unknown): McpJsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function errRpc(id: string | number | null, code: number, message: string): McpJsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function dispatchToolCall(
  id: string | number | null,
  params: Record<string, unknown>,
  handlers: Readonly<Record<string, McpToolHandler>>,
): Promise<McpJsonRpcResponse> {
  const name = typeof params.name === "string" ? params.name : "";
  const handler = handlers[name];
  if (!handler) return errRpc(id, -32602, `Unknown MCP tool: ${name}`);
  const toolArgs =
    params.arguments && typeof params.arguments === "object"
      ? (params.arguments as Record<string, unknown>)
      : {};
  try {
    const value = await handler(toolArgs);
    return okRpc(id, {
      content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
      structuredContent: value,
      isError: false,
    });
  } catch (e) {
    return okRpc(id, {
      content: [
        { type: "text", text: `Tool error: ${e instanceof Error ? e.message : String(e)}` },
      ],
      isError: true,
    });
  }
}

export async function handleShipwrightMcpRequest(
  raw: unknown,
  handlers: Readonly<Record<string, McpToolHandler>>,
  tools: readonly McpToolSpec[] = SHIPWRIGHT_MCP_TOOLS,
): Promise<McpJsonRpcResponse> {
  if (!raw || typeof raw !== "object") return errRpc(null, -32600, "Invalid JSON-RPC request");
  const req = raw as McpJsonRpcRequest;
  const id = req.id ?? null;
  if (req.method === "initialize") {
    return okRpc(id, {
      protocolVersion: SHIPWRIGHT_MCP_PROTOCOL_VERSION,
      serverInfo: SHIPWRIGHT_MCP_SERVER_INFO,
      capabilities: { tools: { listChanged: false } },
    });
  }
  if (req.method === "ping") return okRpc(id, {});
  if (req.method === "tools/list") return okRpc(id, { tools });
  if (req.method === "tools/call") return dispatchToolCall(id, req.params ?? {}, handlers);
  return errRpc(id, -32601, `Method not found: ${String(req.method)}`);
}
