/** Thin CLI command for `shipwright mcp-server` (governed MCP JSON-RPC 2.0 server with TAP Reference Monitor). */
import {
  classifyMcpToolCall,
  createMonitorState,
  evaluateMonitorCall,
} from "../../contexts/governance";
import {
  handleShipwrightMcpRequest,
  type McpToolGuard,
  type McpToolHandler,
  SHIPWRIGHT_MCP_TOOLS,
} from "../../contexts/integrations";
import type { Command } from "../command";
import { buildShipwrightMcpHandlers } from "./mcp-handlers";

function createMcpMonitorGuard(): McpToolGuard {
  let state = createMonitorState();
  return (name, args) => {
    const decision = evaluateMonitorCall(state, classifyMcpToolCall(name, args));
    state = decision.nextState;
    return { allowed: decision.allowed, ruleId: decision.ruleId, reason: decision.reason };
  };
}

async function serveStdio(
  handlers: Record<string, McpToolHandler>,
  stdio: { lines(): AsyncIterable<string>; write(line: string): void },
  guard: McpToolGuard,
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
    const res = await handleShipwrightMcpRequest(req, handlers, SHIPWRIGHT_MCP_TOOLS, guard);
    stdio.write(JSON.stringify(res));
  }
  return 0;
}

export const mcpServerCommand: Command = {
  name: "mcp-server",
  aliases: [],
  summary:
    "Expose 36 governed Shipwright DDD verification, planning, enterprise, and frontier tools over MCP",
  usage: "shipwright mcp-server [--list] [--describe] [--once '<json-rpc>']",
  subcommands: ["serve"],
  async run(args, ctx) {
    if (args.includes("--help") || args.includes("-h")) {
      ctx.io.out(`Usage: ${this.usage}\n\nWithout a flag it serves MCP on stdin and stdout.`);
      return 0;
    }
    if (args.includes("--list")) {
      ctx.io.out(`${JSON.stringify({ tools: SHIPWRIGHT_MCP_TOOLS }, null, 2)}\n`);
      return 0;
    }
    if (args.includes("--describe")) {
      ctx.io.out(
        `${JSON.stringify({ ready: true, protocol: "mcp-2025-03-26", tapMonitor: true, count: SHIPWRIGHT_MCP_TOOLS.length, tools: SHIPWRIGHT_MCP_TOOLS.map((t) => t.name) })}\n`,
      );
      return 0;
    }
    const handlers = buildShipwrightMcpHandlers();
    const guard = createMcpMonitorGuard();
    const onceIdx = args.indexOf("--once");
    if (onceIdx >= 0 && onceIdx + 1 < args.length) {
      let req: unknown;
      try {
        req = JSON.parse(args[onceIdx + 1] ?? "");
      } catch {
        ctx.io.err("Invalid JSON passed to --once\n");
        return 2;
      }
      const res = await handleShipwrightMcpRequest(req, handlers, SHIPWRIGHT_MCP_TOOLS, guard);
      ctx.io.out(`${JSON.stringify(res)}\n`);
      return res.error ? 1 : 0;
    }
    return serveStdio(handlers, ctx.stdio(), guard);
  },
};
