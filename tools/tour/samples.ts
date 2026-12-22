import { INPUTS } from "./sample-inputs";

/** The files that commands need as input: small, valid, and with an answer that is known. */
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const SHA = "a".repeat(40);

const PR = { exportedContracts: [], consumedContracts: [] };
const CAMPAIGN = {
  id: "rel-1",
  title: "Two pull requests",
  prs: [
    { ...PR, id: "pr-1", title: "Add a type", dependsOn: [], ownedPaths: ["src/a.ts"] },
    { ...PR, id: "pr-2", title: "Use the type", dependsOn: ["pr-1"], ownedPaths: ["src/b.ts"] },
  ],
};

const TASK = {
  id: "t1",
  suite: "holdout",
  repo: "https://github.com/acme/calc",
  baseCommit: SHA,
  problem: "Add multiply",
  testPatch: "diff",
  testCommands: [["bun", "test"]],
};

const SPANS = [
  {
    traceId: "tr-1",
    service: "payments",
    operation: "POST /refund",
    httpRoute: "/refund",
    status: "error",
    statusCode: 503,
    errorMessage: "upstream gateway unavailable",
  },
  { traceId: "tr-2", service: "payments", operation: "GET /health", status: "ok" },
];

const TRACE = {
  id: "t1",
  method: "GET",
  path: "/orders",
  expectedStatus: 200,
  latencyMs: 25,
  responseBody: '{"ok":true}',
};

export const SAMPLES: Readonly<Record<string, string>> = {
  ...INPUTS,
  "samples/spec.md": `# Orders

## Requirements

- REQ-001: The API must return 200 when quantity is at most 10.
- REQ-002: The API must reject an order when quantity is greater than 10.

## Acceptance criteria

- [ ] Given a quantity of 11, when an order is sent, then the API returns 422.
`,
  "samples/spec.json": json({ requirements: [{ id: "REQ-001" }, { id: "REQ-002" }] }),
  "samples/evidence.json": json({
    bindings: ["REQ-001", "REQ-002"].map((reqId) => ({
      reqId,
      artifact: "orders.test.ts",
      kind: "unit_test",
      passed: true,
    })),
  }),
  "samples/half-evidence.json": json({
    bindings: [{ reqId: "REQ-001", artifact: "orders.test.ts", kind: "unit_test", passed: true }],
  }),
  "samples/project/config/policy.json": json({
    evidence: {
      collectors: [{ name: "adds-up", type: "cli", command: "expr 2 + 3", expectedExitCode: 0 }],
    },
  }),
  "samples/campaign.json": json(CAMPAIGN),
  "samples/tasks.json": json({ name: "tour", tasks: [TASK] }),
  "samples/arms.json": json({
    baseline: "cc",
    arms: [{ id: "cc", kind: "claude-code", model: "opus", estimateUsd: 2 }],
  }),
  "samples/spans.json": json(SPANS),
  "samples/traces.json": json([TRACE]),
  "samples/auth.log": "Error: Invalid API key · Please run /login\n",
};
