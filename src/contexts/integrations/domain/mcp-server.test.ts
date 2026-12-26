import { describe, expect, test } from "bun:test";
import { handleShipwrightMcpRequest, SHIPWRIGHT_MCP_PROTOCOL_VERSION } from "./mcp-server";

describe("Shipwright MCP JSON-RPC 2.0 server", () => {
  test("handles initialize, ping, tools/list, and tools/call cleanly", async () => {
    const init = await handleShipwrightMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "initialize" },
      {},
    );
    expect(init.error).toBeUndefined();
    expect((init.result as { protocolVersion: string }).protocolVersion).toBe(
      SHIPWRIGHT_MCP_PROTOCOL_VERSION,
    );

    const list = await handleShipwrightMcpRequest(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {},
    );
    const tools = (list.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.some((t) => t.name === "shipwright_model_route")).toBe(true);
    expect(tools.some((t) => t.name === "shipwright_trust_tier")).toBe(true);

    const call = await handleShipwrightMcpRequest(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "shipwright_trust_tier",
          arguments: { files: ["src/auth/login.ts"], linesChanged: 20 },
        },
      },
      { shipwright_trust_tier: (a) => ({ tier: "T3", files: a.files }) },
    );
    expect(call.error).toBeUndefined();
    const res = call.result as { isError: boolean; structuredContent: { tier: string } };
    expect(res.isError).toBe(false);
    expect(res.structuredContent.tier).toBe("T3");
  });

  test("returns JSON-RPC error for unknown tool or unknown method", async () => {
    const badTool = await handleShipwrightMcpRequest(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope" } },
      {},
    );
    expect(badTool.error?.code).toBe(-32602);
    const badMethod = await handleShipwrightMcpRequest(
      { jsonrpc: "2.0", id: 5, method: "unknown/method" },
      {},
    );
    expect(badMethod.error?.code).toBe(-32601);
  });

  test("hostile regressions: rejects array arguments, wrong argument types, and missing required params fail-closed", async () => {
    let called = false;
    const handlers = {
      shipwright_trust_tier: (a: Record<string, unknown>) => {
        called = true;
        return { ok: true, files: a.files };
      },
    };
    const arrArgs = await handleShipwrightMcpRequest(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "shipwright_trust_tier",
          arguments: ["evil"] as unknown as Record<string, unknown>,
        },
      },
      handlers,
    );
    expect(arrArgs.error?.code).toBe(-32602);

    const wrongType = await handleShipwrightMcpRequest(
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name: "shipwright_trust_tier",
          arguments: { files: "not-an-array", linesChanged: 10 },
        },
      },
      handlers,
    );
    expect((wrongType.result as { isError: boolean }).isError).toBe(true);

    const missingReq = await handleShipwrightMcpRequest(
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "shipwright_trust_tier", arguments: {} },
      },
      handlers,
    );
    expect((missingReq.result as { isError: boolean }).isError).toBe(true);
    expect(called).toBe(false);
  });
});
