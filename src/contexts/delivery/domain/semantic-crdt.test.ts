import { describe, expect, test } from "bun:test";
import { areConcurrent, happensBefore, mergeSymbolWorkspaces } from "./semantic-crdt";

describe("Symbol-Addressed Semantic AST-CRDT Workspace (arXiv:2608.23740)", () => {
  test("vector clocks distinguish causal ordering from concurrency", () => {
    expect(happensBefore({ a: 1, b: 0 }, { a: 2, b: 1 })).toBe(true);
    expect(areConcurrent({ a: 1, b: 0 }, { a: 0, b: 1 })).toBe(true);
    expect(areConcurrent({ a: 1, b: 0 }, { a: 2, b: 0 })).toBe(false);
  });

  test("flags concurrent cross-symbol contract drift and emits live ContractDelta notifications", () => {
    const report = mergeSymbolWorkspaces([
      {
        opId: "1",
        agentId: "worker-auth",
        symbolId: "src/auth.ts#verifyToken",
        kind: "signature",
        payload: "(token: string, aud: string) => Claims",
        clock: { "worker-auth": 1, "worker-api": 0 },
      },
      {
        opId: "2",
        agentId: "worker-api",
        symbolId: "src/api.ts#route",
        kind: "body",
        payload: "verifyToken(tok)",
        dependsOnSymbols: ["src/auth.ts#verifyToken"],
        clock: { "worker-auth": 0, "worker-api": 1 },
      },
    ]);
    expect(report.clean).toBe(false);
    expect(report.conflicts[0]?.kind).toBe("CONTRACT_DRIFT_DEPENDENCY");
    expect(report.contractDeltas[0]?.notifyAgents).toEqual(["worker-api"]);
  });

  test("cleanly merges causally ordered updates without false conflicts", () => {
    const report = mergeSymbolWorkspaces([
      {
        opId: "1",
        agentId: "worker-auth",
        symbolId: "src/auth.ts#verifyToken",
        kind: "signature",
        payload: "(token: string, aud: string) => Claims",
        clock: { "worker-auth": 1, "worker-api": 0 },
      },
      {
        opId: "2",
        agentId: "worker-api",
        symbolId: "src/api.ts#route",
        kind: "body",
        payload: "verifyToken(tok, 'api')",
        dependsOnSymbols: ["src/auth.ts#verifyToken"],
        clock: { "worker-auth": 1, "worker-api": 1 },
      },
    ]);
    expect(report.clean).toBe(true);
    expect(report.conflicts).toEqual([]);
    expect(report.mergedClock).toEqual({ "worker-auth": 1, "worker-api": 1 });
  });

  test("detects concurrent divergent signatures on the same symbol", () => {
    const report = mergeSymbolWorkspaces([
      {
        opId: "1",
        agentId: "a",
        symbolId: "src/x.ts#fn",
        kind: "signature",
        payload: "(x: number) => string",
        clock: { a: 1, b: 0 },
      },
      {
        opId: "2",
        agentId: "b",
        symbolId: "src/x.ts#fn",
        kind: "signature",
        payload: "(x: string) => number",
        clock: { a: 0, b: 1 },
      },
    ]);
    expect(report.clean).toBe(false);
    expect(report.conflicts[0]?.kind).toBe("CONCURRENT_SIGNATURE_CLASH");
  });
});
