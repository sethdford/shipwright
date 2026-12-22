import { type McpToolSpec, SHIPWRIGHT_MCP_TOOLS } from "./mcp-tools-catalog";

export { type McpToolSpec, SHIPWRIGHT_MCP_TOOLS };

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

/** TAP Reference Monitor hook (arXiv:2612.19882): mediates every MCP tool call before execution. */
export type McpToolGuard = (
  name: string,
  args: Record<string, unknown>,
) => { readonly allowed: boolean; readonly ruleId: string; readonly reason: string };

export const SHIPWRIGHT_MCP_PROTOCOL_VERSION = "2025-03-26";
export const SHIPWRIGHT_MCP_SERVER_INFO = {
  name: "shipwright-mcp",
  version: "16.1.0",
} as const;

function okRpc(id: string | number | null, result: unknown): McpJsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function errRpc(id: string | number | null, code: number, message: string): McpJsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolErrorResult(id: string | number | null, text: string): McpJsonRpcResponse {
  return okRpc(id, { content: [{ type: "text", text }], isError: true });
}

async function dispatchToolCall(
  id: string | number | null,
  params: Record<string, unknown>,
  handlers: Readonly<Record<string, McpToolHandler>>,
  guard?: McpToolGuard,
): Promise<McpJsonRpcResponse> {
  const name = typeof params.name === "string" ? params.name : "";
  const handler = handlers[name];
  if (!handler) return errRpc(id, -32602, `Unknown MCP tool: ${name}`);
  const toolArgs =
    params.arguments && typeof params.arguments === "object"
      ? (params.arguments as Record<string, unknown>)
      : {};
  if (guard) {
    const verdict = guard(name, toolArgs);
    if (!verdict.allowed) {
      return toolErrorResult(
        id,
        `TAP Reference Monitor denied (${verdict.ruleId}): ${verdict.reason}`,
      );
    }
  }
  try {
    const value = await handler(toolArgs);
    return okRpc(id, {
      content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
      structuredContent: value,
      isError: false,
    });
  } catch (e) {
    return toolErrorResult(id, `Tool error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export async function handleShipwrightMcpRequest(
  raw: unknown,
  handlers: Readonly<Record<string, McpToolHandler>>,
  tools: readonly McpToolSpec[] = SHIPWRIGHT_MCP_TOOLS,
  guard?: McpToolGuard,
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
  if (req.method === "tools/call") return dispatchToolCall(id, req.params ?? {}, handlers, guard);
  return errRpc(id, -32601, `Method not found: ${String(req.method)}`);
}
