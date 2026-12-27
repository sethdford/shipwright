import { INPUTS } from "./sample-inputs";

/** The files that commands need as input: small, valid, and with an answer that is known. */
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const SHA = "a".repeat(40);

const TASK = {
  id: "t1",
  suite: "holdout",
  repo: "https://github.com/acme/calc",
  baseCommit: SHA,
  problem: "Add multiply",
  testPatch: "diff",
  testCommands: [["bun", "test"]],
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
  "samples/evidence.json": json({
    bindings: ["REQ-001", "REQ-002"].map((reqId) => ({
      reqId,
      artifact: "orders.test.ts",
      kind: "unit_test",
      passed: true,
    })),
  }),
  "samples/tasks.json": json({ name: "tour", tasks: [TASK] }),
  "samples/arms.json": json({
    baseline: "cc",
    arms: [{ id: "cc", kind: "claude-code", model: "opus", estimateUsd: 2 }],
  }),
  "samples/auth.log": "Error: Invalid API key · Please run /login\n",
};
