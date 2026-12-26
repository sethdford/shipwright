import { type McpToolSpec, SHIPWRIGHT_MCP_TOOLS } from "./mcp-tools-catalog";

export { type McpToolSpec, SHIPWRIGHT_MCP_TOOLS };

type JsonRpcId = string | number | null;

export interface McpJsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: JsonRpcId;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}

export interface McpJsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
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
  version: "18.1.0",
} as const;

function okRpc(id: JsonRpcId, result: unknown): McpJsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function errRpc(id: JsonRpcId, code: number, message: string): McpJsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolErrorResult(id: JsonRpcId, text: string): McpJsonRpcResponse {
  return okRpc(id, { content: [{ type: "text", text }], isError: true });
}

function matchesSchemaType(val: unknown, expected: unknown): boolean {
  if (typeof expected !== "string") return true;
  if (expected === "string") return typeof val === "string";
  if (expected === "boolean") return typeof val === "boolean";
  if (expected === "number") return typeof val === "number" && Number.isFinite(val);
  if (expected === "integer") return typeof val === "number" && Number.isInteger(val);
  if (expected === "array") return Array.isArray(val);
  if (expected === "object") return Boolean(val) && typeof val === "object" && !Array.isArray(val);
  return true;
}

function validateToolArguments(
  spec: McpToolSpec | undefined,
  args: Record<string, unknown>,
): string | null {
  if (!spec?.inputSchema) return null;
  const schema = spec.inputSchema as {
    readonly required?: readonly string[];
    readonly properties?: Readonly<
      Record<string, { readonly type?: string; readonly enum?: readonly unknown[] }>
    >;
  };
  for (const reqKey of schema.required ?? []) {
    if (!(reqKey in args) || args[reqKey] === undefined) {
      return `Missing required MCP argument '${reqKey}' for ${spec.name}`;
    }
  }
  const props = schema.properties ?? {};
  for (const [k, val] of Object.entries(args)) {
    const def = props[k];
    if (!def || val === undefined) continue;
    if (!matchesSchemaType(val, def.type)) {
      return `Invalid type for '${k}' in ${spec.name} (expected ${String(def.type)})`;
    }
    if (Array.isArray(def.enum) && !def.enum.includes(val)) {
      return `Invalid value for '${k}' in ${spec.name} (expected one of ${def.enum.join(", ")})`;
    }
  }
  return null;
}

const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

async function dispatchToolCall(
  id: JsonRpcId,
  params: Record<string, unknown>,
  handlers: Readonly<Record<string, McpToolHandler>>,
  tools: readonly McpToolSpec[],
  guard?: McpToolGuard,
): Promise<McpJsonRpcResponse> {
  const name = typeof params.name === "string" ? params.name : "";
  const handler = handlers[name];
  if (!handler) return errRpc(id, -32602, `Unknown MCP tool: ${name}`);
  if (params.arguments !== undefined && !isPlainObj(params.arguments)) {
    return errRpc(id, -32602, `Invalid params.arguments for ${name} (must be a JSON object)`);
  }
  const toolArgs = (params.arguments ?? {}) as Record<string, unknown>;
  if (guard) {
    const verdict = guard(name, toolArgs);
    if (!verdict.allowed) {
      return toolErrorResult(
        id,
        `TAP Reference Monitor denied (${verdict.ruleId}): ${verdict.reason}`,
      );
    }
  }
  const schemaErr = validateToolArguments(
    tools.find((t) => t.name === name),
    toolArgs,
  );
  if (schemaErr) return toolErrorResult(id, schemaErr);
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
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return errRpc(null, -32600, "Invalid JSON-RPC request");
  }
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
  if (req.method === "tools/call") {
    return dispatchToolCall(id, req.params ?? {}, handlers, tools, guard);
  }
  return errRpc(id, -32601, `Method not found: ${String(req.method)}`);
}
