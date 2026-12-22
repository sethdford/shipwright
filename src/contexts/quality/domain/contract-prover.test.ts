import { describe, expect, test } from "bun:test";
import {
  auditContractEvolution,
  parseServiceContractText,
  type ServiceContract,
} from "./contract-prover";

describe("contract-prover (v17.0 Pillar 5 — Wire & Liskov Subtyping Prover)", () => {
  const baseContract: ServiceContract = {
    name: "orders-v1",
    format: "ir",
    operations: [
      {
        name: "POST /v1/orders",
        requestFields: [
          { name: "amountCents", type: "integer", required: true, min: 100, max: 100_000 },
          { name: "currency", type: "string", required: true, enumValues: ["USD", "EUR"] },
        ],
        responseFields: [
          { name: "orderId", type: "string", required: true },
          { name: "feeBps", type: "integer", required: true, min: 0, max: 500 },
        ],
      },
    ],
  };

  test("approves backward-compatible widening of request range, enum addition, and response narrowing", () => {
    const headSafe: ServiceContract = {
      name: "orders-v2",
      format: "ir",
      operations: [
        {
          name: "POST /v1/orders",
          requestFields: [
            { name: "amountCents", type: "integer", required: true, min: 50, max: 250_000 },
            { name: "currency", type: "string", required: true, enumValues: ["USD", "EUR", "GBP"] },
            { name: "couponCode", type: "string", required: false },
          ],
          responseFields: [
            { name: "orderId", type: "string", required: true },
            { name: "feeBps", type: "integer", required: true, min: 0, max: 300 },
          ],
        },
      ],
    };
    const res = auditContractEvolution(baseContract, headSafe);
    expect(res.structurallyCompatible).toBe(true);
    expect(res.smt2).toContain("(set-logic QF_LIA)");
  });

  test("catches Protobuf wire tag mutation and newly-required request field fail-closed", () => {
    const p1 = parseServiceContractText(
      "order.proto",
      `message Order {\n  string id = 1;\n  int32 total = 2;\n}\n`,
    );
    const p2 = parseServiceContractText(
      "order.proto",
      `message Order {\n  string id = 1;\n  int32 total = 3;\n}\n`,
    );
    expect(p1 && p2).toBeTruthy();
    const res = auditContractEvolution(p1 as ServiceContract, p2 as ServiceContract);
    expect(res.structurallyCompatible).toBe(false);
    expect(res.violations.some((v) => v.includes("wire tag"))).toBe(true);
  });
});
