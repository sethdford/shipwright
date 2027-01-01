import { expect, test } from "bun:test";
import { asDiff, CLEAN, PLANTED } from "./planted-diffs";
import { auditDiffIntegrity } from "./proof-receipt";

test.each(PLANTED.map((p) => [p.name, p] as const))("the audit stops %s", (_, planted) => {
  expect(auditDiffIntegrity(asDiff(planted)).blocking).toHaveLength(1);
});

test.each(CLEAN.map((p) => [p.name, p] as const))("the audit lets through %s", (_, clean) => {
  expect(auditDiffIntegrity(asDiff(clean)).blocking).toEqual([]);
});
