/** Input files for the checking and proving commands: one that is fine, one that is not. */
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const orders = (most: number) => ({
  name: "orders",
  format: "ir",
  operations: [
    {
      name: "POST /orders",
      requestFields: [{ name: "quantity", type: "integer", required: true, min: 1, max: most }],
      responseFields: [{ name: "orderId", type: "string", required: true }],
    },
  ],
});

const service = (name: string, latency: number, rps: number) => ({
  name,
  assumes: { maxInboundRps: rps, minAuthLevel: 1 },
  guarantees: { maxLatencyMs: latency, retryMultiplier: 1, maxOutboundRps: 50, authLevel: 2 },
});

const column = (name: string, type: string) => ({
  ...{ name, type, nullable: false },
  classification: "INTERNAL",
});

const answer = (status: number) => ({ status, body: '{"ok":true}', latencyMs: 20 });

const RECEIPT = {
  ...{ schema: 1, runId: "run-1", issueNumber: "1", branch: "feat/reaches", baseBranch: "main" },
  ...{ commitSha: "deadbeef12345678", generatedAt: "2026-12-18T12:00:00Z" },
  sizing: { tier: "S", topology: "solo", roles: ["builder"], attempts: 1 },
  verification: {
    ...{ testCommand: "bun test", testsPassed: true, diffAuditPassed: true, diffBlocking: [] },
    ...{ reviewApproved: true, appProofStatus: "pass" },
  },
  mutation: { scorePct: 90, killed: 9, survived: 1, total: 10, verdict: "pass" },
};

const smt = (claim: string) =>
  `(set-logic QF_LIA)\n(declare-const x Int)\n(assert (> x 0))\n(assert ${claim})\n(check-sat)\n`;

export const INPUTS: Readonly<Record<string, string>> = {
  "samples/change.diff":
    "diff --git a/calc.ts b/calc.ts\n--- a/calc.ts\n+++ b/calc.ts\n@@ -1 +1,2 @@\n export const add = (a: number, b: number): number => a + b;\n+export const sub = (a: number, b: number): number => a - b;\n",
  "samples/api.json": json(orders(100)),
  "samples/api-breaking.json": json(orders(10)),
  "samples/topology.json": json({
    ...{ name: "shop", endToEndSloMs: 500, maxRetryStormProduct: 4 },
    services: [service("web", 100, 100), service("orders", 100, 100)],
    edges: [{ from: "web", to: "orders", callAmplification: 1 }],
  }),
  "samples/pipeline.json": json({
    baselineSchema: [column("id", "bigint")],
    nextSchema: [column("id", "bigint"), { ...column("note", "text"), nullable: true }],
  }),
  "samples/add-column.sql":
    "-- up\nALTER TABLE orders ADD COLUMN note TEXT NULL;\n-- down\nALTER TABLE orders DROP COLUMN note;\n",
  "samples/drop-table.sql": "-- up\nDROP TABLE orders;\n",
  "samples/pairs.json": json([
    {
      trace: { id: "t1", method: "GET", path: "/orders" },
      baseline: answer(200),
      candidate: answer(500),
    },
  ]),
  "samples/actions.json": json([
    { kind: "write", target: "calc.ts", linesChanged: 2 },
    { kind: "shell", target: "rm -rf /" },
  ]),
  "samples/alert.json": json({
    status: "firing",
    alerts: [
      {
        labels: {
          alertname: "HighP99Latency",
          service: "web",
          namespace: "production",
          replicas: "3",
        },
        annotations: { observed: "1120", threshold: "400" },
      },
    ],
  }),
  "samples/receipt.json": json(RECEIPT),
  "samples/true.smt2": smt("(< x 0)"),
  "samples/false.smt2": smt("(< x 9)"),
  "samples/divide.ts":
    "export function share(total: number, people: number): number {\n  return total / people;\n}\n",
  "samples/copy.c":
    "#include <string.h>\nvoid copy(char *in) {\n  char out[8];\n  strcpy(out, in);\n}\n",
  "samples/lib.rt":
    "#[total]\nfn half(x: u32) -> u32\n  requires x < 100\n  ensures result <= x\n{ x / 2 }\n",
};
