import { describe, expect, test } from "bun:test";
import { BunProcessRunner } from "../adapters/process/bun-process-runner";
import {
  classifyMcpToolCall,
  compileMonitorSoundnessSmt2,
  createMonitorState,
  evaluateMonitorCall,
} from "../contexts/governance";
import { handleShipwrightMcpRequest, SHIPWRIGHT_MCP_TOOLS } from "../contexts/integrations";

describe("Live Z3 TAP Reference Monitor Soundness Proof (arXiv:2612.19882)", () => {
  test("real Z3 proves compileMonitorSoundnessSmt2() is UNSAT (PROVED_SOP_SOUND)", async () => {
    const runner = new BunProcessRunner({ reapGroup: true });
    const smt2 = compileMonitorSoundnessSmt2();
    const res = await runner.run({
      argv: ["z3", "-in"],
      stdin: smt2,
      timeoutMs: 15_000,
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trim()).toBe("unsat");
  });

  test("mounted TAP guard blocks protected-path edits and bypass payloads before MCP handler executes", async () => {
    let executed = 0;
    let state = createMonitorState();
    const guard = (name: string, args: Record<string, unknown>) => {
      const dec = evaluateMonitorCall(state, classifyMcpToolCall(name, args));
      state = dec.nextState;
      return { allowed: dec.allowed, ruleId: dec.ruleId, reason: dec.reason };
    };
    const handlers = {
      shipwright_patch_apply: () => {
        executed += 1;
        return { ok: true };
      },
    };
    const res = await handleShipwrightMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "shipwright_patch_apply",
          arguments: { path: ".github/workflows/test.yml" },
        },
      },
      handlers,
      SHIPWRIGHT_MCP_TOOLS,
      guard,
    );
    expect(executed).toBe(0);
    expect((res.result as { isError?: boolean }).isError).toBe(true);
  });
});
