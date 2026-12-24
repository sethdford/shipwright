import { type ZodType, z } from "zod";

/**
 * The schema of an answer, as Claude Code's `--json-schema` takes it. Without `$schema`: Claude Code
 * knows no draft 2020-12, which zod names there, and then refuses the whole call.
 */
export function jsonSchemaOf(schema: ZodType): Record<string, unknown> {
  const { $schema: _, ...rest } = z.toJSONSchema(schema);
  return rest;
}
