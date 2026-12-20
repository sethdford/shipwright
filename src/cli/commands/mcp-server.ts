/** Thin CLI command for `shipwright mcp-server` (governed MCP JSON-RPC 2.0 server). */
import {
  handleShipwrightMcpRequest,
  type McpToolHandler,
  SHIPWRIGHT_MCP_TOOLS,
} from "../../contexts/integrations";
import type { Command } from "../command";
import { buildShipwrightMcpHandlers } from "./mcp-handlers";

async function serveStdio(
  handlers: Record<string, McpToolHandler>,
  stdio: { lines(): AsyncIterable<string>; write(line: string): void },
): Promise<number> {
  for await (const raw of stdio.lines()) {
    const line = raw.trim();
    if (!line) continue;
    let req: unknown;
    try {
      req = JSON.parse(line);
    } catch {
      stdio.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        }),
      );
      continue;
    }
    const res = await handleShipwrightMcpRequest(req, handlers);
    stdio.write(JSON.stringify(res));
  }
  return 0;
}

export const mcpServerCommand: Command = {
  name: "mcp-server",
  aliases: [],
  summary: "Expose 21 governed Shipwright DDD verification, planning, and routing tools over MCP",
  usage: "shipwright mcp-server [--list] [--describe] [--once '<json-rpc>']",
  async run(args, ctx) {
    if (args.includes("--list")) {
      ctx.io.out(`${JSON.stringify({ tools: SHIPWRIGHT_MCP_TOOLS }, null, 2)}\n`);
      return 0;
    }
    if (args.includes("--describe")) {
      ctx.io.out(
        `${JSON.stringify({ ready: true, protocol: "mcp-2025-03-26", count: SHIPWRIGHT_MCP_TOOLS.length, tools: SHIPWRIGHT_MCP_TOOLS.map((t) => t.name) })}\n`,
      );
      return 0;
    }
    const handlers = buildShipwrightMcpHandlers();
    const onceIdx = args.indexOf("--once");
    if (onceIdx >= 0 && onceIdx + 1 < args.length) {
      let req: unknown;
      try {
        req = JSON.parse(args[onceIdx + 1] ?? "");
      } catch {
        ctx.io.err("Invalid JSON passed to --once\n");
        return 2;
      }
      const res = await handleShipwrightMcpRequest(req, handlers);
      ctx.io.out(`${JSON.stringify(res)}\n`);
      return res.error ? 1 : 0;
    }
    return serveStdio(handlers, ctx.stdio());
  },
};
