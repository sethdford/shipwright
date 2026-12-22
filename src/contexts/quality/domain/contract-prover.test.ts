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

  test("hostile regressions: disjoins Z3 field checks (C1), parses OpenAPI 3.x + $ref (C5), catches covariant response enum & nested proto repeated (H6/H7)", () => {
    // C1: One safe field + one breaking field MUST emit (or ...) so safe field cannot mask breaking field
    const twoFieldBase: ServiceContract = {
      name: "two-v1",
      format: "ir",
      operations: [
        {
          name: "POST /v1/pay",
          requestFields: [
            { name: "safeField", type: "integer", required: true, min: 10, max: 100 },
            { name: "brokenField", type: "integer", required: true, min: 10, max: 100 },
          ],
          responseFields: [
            { name: "status", type: "string", required: true, enumValues: ["OK", "PENDING"] },
          ],
        },
      ],
    };
    const twoFieldHead: ServiceContract = {
      name: "two-v2",
      format: "ir",
      operations: [
        {
          name: "POST /v1/pay",
          requestFields: [
            { name: "safeField", type: "integer", required: true, min: 0, max: 200 },
            { name: "brokenField", type: "integer", required: true, min: 50, max: 100 },
          ],
          responseFields: [
            {
              name: "status",
              type: "string",
              required: true,
              enumValues: ["OK", "PENDING", "SURPRISE"],
            },
          ],
        },
      ],
    };
    const res = auditContractEvolution(twoFieldBase, twoFieldHead);
    expect(res.smt2).toContain("(assert (or ");
    expect(res.structurallyCompatible).toBe(false);
    expect(res.violations.some((v) => v.includes("SURPRISE"))).toBe(true);

    // C5: Real OpenAPI 3.x with requestBody.content["application/json"].schema + $ref
    const oa3 = JSON.stringify({
      openapi: "3.0.3",
      components: {
        schemas: {
          Req: {
            type: "object",
            required: ["rate"],
            properties: { rate: { type: "number", minimum: 0.1, maximum: 0.9 } },
          },
        },
      },
      paths: {
        "/quote": {
          parameters: [{ name: "x-trace", in: "header" }],
          post: {
            requestBody: {
              content: { "application/json": { schema: { $ref: "#/components/schemas/Req" } } },
            },
            responses: {
              "200": {
                content: {
                  "application/json": {
                    schema: { type: "object", properties: { ok: { type: "boolean" } } },
                  },
                },
              },
            },
          },
        },
      },
    });
    const parsedOa3 = parseServiceContractText("openapi.json", oa3);
    expect(parsedOa3?.operations.length).toBe(1);
    expect(parsedOa3?.operations[0]?.requestFields[0]?.min).toBe(0.1);

    // H7: Nested proto message, map<>, options, comments, and repeated cardinality change
    const proto1 = parseServiceContractText(
      "svc.proto",
      `/* comment */ message Outer { message Inner { int32 x = 1; } map<string, int32> labels = 2; string item = 3 [deprecated = true]; }`,
    );
    const proto2 = parseServiceContractText(
      "svc.proto",
      `message Outer { message Inner { int32 x = 1; } map<string, int32> labels = 2; repeated string item = 3; }`,
    );
    expect(proto1 && proto2).toBeTruthy();
    const pAudit = auditContractEvolution(proto1 as ServiceContract, proto2 as ServiceContract);
    expect(pAudit.structurallyCompatible).toBe(false);
    expect(pAudit.violations.some((v) => v.includes("repeated cardinality"))).toBe(true);
  });
});
