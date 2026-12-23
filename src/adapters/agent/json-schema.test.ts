import { expect, test } from "bun:test";
import { z } from "zod";
import { jsonSchemaOf } from "./json-schema";

test("the schema names no draft, which Claude Code would refuse", () => {
  expect(jsonSchemaOf(z.object({ a: z.number() }))).toEqual({
    type: "object",
    properties: { a: { type: "number" } },
    required: ["a"],
    additionalProperties: false,
  });
});
