import { describe, expect, test } from "bun:test";
import { handleShipwrightMcpRequest, SHIPWRIGHT_MCP_TOOLS } from "../../contexts/integrations";
import { listCapabilities } from "../../contexts/platform";
import { buildShipwrightMcpHandlers } from "./mcp-handlers";

/** These answer without input: they list things, or say what is unclear or missing in the text. */
const RUNS_WITHOUT_INPUT = new Set([
  "shipwright_capabilities_list",
  "shipwright_model_route",
  "shipwright_cross_family_review_plan",
  "shipwright_spec_check",
]);

async function callTool(name: string, args: Record<string, unknown>) {
  const request = {
    jsonrpc: "2.0",
    id: name,
    method: "tools/call",
    params: { name, arguments: args },
  };
  const res = await handleShipwrightMcpRequest(request, buildShipwrightMcpHandlers());
  return res.result as { isError: boolean; structuredContent: unknown };
}

describe("Shipwright MCP server", () => {
  test("exposes 8 tools, 1-to-1 with capability catalog and handler registry", () => {
    const handlers = buildShipwrightMcpHandlers();
    expect(SHIPWRIGHT_MCP_TOOLS).toHaveLength(8);
    const catalogMcp = new Set(listCapabilities({ mcpOnly: true }).map((c) => c.mcpTool));
    for (const tool of SHIPWRIGHT_MCP_TOOLS) {
      expect(typeof handlers[tool.name]).toBe("function");
      expect(catalogMcp.has(tool.name)).toBe(true);
    }
  });

  test("a tool that was given nothing reports an error, never a pass", async () => {
    const needInput = SHIPWRIGHT_MCP_TOOLS.filter((t) => !RUNS_WITHOUT_INPUT.has(t.name));
    expect(needInput.length).toBe(4);
    for (const tool of needInput) {
      const res = await callTool(tool.name, {});
      expect({ tool: tool.name, isError: res.isError }).toEqual({ tool: tool.name, isError: true });
    }
  });
});
