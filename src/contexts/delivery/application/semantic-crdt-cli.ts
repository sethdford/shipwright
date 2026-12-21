/**
 * Pillar 3b (v12.0, ADR-0037): F2 CLI handler for `shipwright merge-train crdt`.
 */
import { mergeSymbolWorkspaces, type SymbolEditOp } from "../domain/semantic-crdt";

export interface SemanticCrdtCliIO {
  out(line: string): void;
  err(line: string): void;
}

const DEMO_OPS: readonly SymbolEditOp[] = [
  {
    opId: "op-1",
    agentId: "worker-auth",
    symbolId: "src/auth.ts#verifyToken",
    kind: "signature",
    payload: "(token: string, audience: string) => Result<Claims>",
    clock: { "worker-auth": 2, "worker-api": 0 },
  },
  {
    opId: "op-2",
    agentId: "worker-api",
    symbolId: "src/routes/orders.ts#handleOrder",
    kind: "body",
    payload: "const claims = verifyToken(req.token);",
    dependsOnSymbols: ["src/auth.ts#verifyToken"],
    clock: { "worker-auth": 0, "worker-api": 1 },
  },
];

export function runSemanticCrdtCli(args: readonly string[], io: SemanticCrdtCliIO): number {
  const json = args.includes("--json");
  const report = mergeSymbolWorkspaces(DEMO_OPS);
  if (json) {
    io.out(JSON.stringify(report, null, 2));
    return report.clean ? 0 : 2;
  }
  const lines = [
    `AST-CRDT Workspace Merge: ${report.clean ? "CLEAN" : "SEMANTIC_CONFLICT"} (${Object.keys(report.liveSymbols).length} live symbols, ${report.contractDeltas.length} contract deltas, ${report.conflicts.length} conflicts)`,
    ...report.conflicts.map((c) => `  [${c.kind}] ${c.detail}`),
    ...report.contractDeltas.map(
      (d) => `  [DELTA] ${d.symbolId} -> notify ${d.notifyAgents.join(", ")}: ${d.newSignature}`,
    ),
  ];
  io.out(lines.join("\n"));
  return report.clean ? 0 : 2;
}
