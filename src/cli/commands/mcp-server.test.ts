import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { mcpServerCommand } from "./mcp-server";

describe("shipwright mcp-server CLI", () => {
  test("lists governed MCP tools with --list", async () => {
    const cap = captureIO();
    const code = await mcpServerCommand.run(["--list"], commandContext(cap));
    expect(code).toBe(0);
    const parsed = JSON.parse(cap.outLines.join("")) as { tools: Array<{ name: string }> };
    expect(parsed.tools.length).toBeGreaterThanOrEqual(5);
  });

  test("executes tools/call over JSON-RPC with --once", async () => {
    const cap = captureIO();
    const req = JSON.stringify({
      jsonrpc: "2.0",
      id: "mcp-1",
      method: "tools/call",
      params: {
        name: "shipwright_model_route",
        arguments: { stage: "redteam", tier: "XL", providers: ["anthropic", "openai", "google"] },
      },
    });
    const code = await mcpServerCommand.run(["--once", req], commandContext(cap));
    expect(code).toBe(0);
    const parsed = JSON.parse(cap.outLines.join("")) as {
      result: { isError: boolean; structuredContent: { provider: string; model: string } };
    };
    expect(parsed.result.isError).toBe(false);
    expect(parsed.result.structuredContent.model).toBeTruthy();
  });
});
