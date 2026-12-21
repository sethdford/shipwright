import { describe, expect, test } from "bun:test";
import { detectSemanticMergeConflicts, extractContractChanges } from "./semantic-merge";

describe("Pre-Merge Cross-Worker Semantic Merge-Conflict Detector (arXiv:2611.02285)", () => {
  test("detects arity change, removed export, and removed field across 100% disjoint worker files", () => {
    const producerDiff = [
      "diff --git a/src/auth/token.ts b/src/auth/token.ts",
      "--- a/src/auth/token.ts",
      "+++ b/src/auth/token.ts",
      "@@ -1,10 +1,10 @@",
      " export interface SessionInfo {",
      "-  readonly legacyToken: string;",
      "+  readonly bearerJwt: string;",
      " }",
      "-export function verifySession(id: string): boolean {",
      "+export function verifySession(id: string, tenantId: string): boolean {",
      "   return id.length > 0 && tenantId.length > 0;",
      " }",
      "-export const OLD_TTL_MS = 5000;",
    ].join("\n");

    const consumerDiff = [
      "diff --git a/src/api/handler.ts b/src/api/handler.ts",
      "--- a/src/api/handler.ts",
      "+++ b/src/api/handler.ts",
      "@@ -1,3 +1,8 @@",
      "+import { verifySession, OLD_TTL_MS } from '../auth/token';",
      "+export function handle(s: { legacyToken: string }) {",
      "+  const ok = verifySession(s.legacyToken);",
      "+  return ok ? OLD_TTL_MS : 0;",
      "+}",
    ].join("\n");

    const changes = extractContractChanges("worker-auth", producerDiff);
    expect(changes.map((c) => `${c.kind}:${c.symbol}`).sort()).toEqual([
      "arity_change:verifySession",
      "field_removed:legacyToken",
      "removed_export:OLD_TTL_MS",
    ]);

    const conflicts = detectSemanticMergeConflicts([
      { nodeId: "worker-auth", diff: producerDiff },
      { nodeId: "worker-api", diff: consumerDiff },
    ]);
    expect(conflicts).toHaveLength(3);
    expect(conflicts.map((c) => `${c.kind}:${c.symbol}`).sort()).toEqual([
      "arity_change:verifySession",
      "field_removed:legacyToken",
      "removed_export:OLD_TTL_MS",
    ]);
    expect(
      conflicts.every(
        (c) => c.producerWorker === "worker-auth" && c.consumerWorker === "worker-api",
      ),
    ).toBe(true);
  });

  test("returns zero conflicts when disjoint workers do not break each other's contracts", () => {
    const w1 = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,3 @@",
      "+export function helperA(x: number): number { return x + 1; }",
    ].join("\n");
    const w2 = [
      "diff --git a/src/b.ts b/src/b.ts",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "@@ -1,2 +1,3 @@",
      "+export function helperB(y: number): number { return y * 2; }",
    ].join("\n");
    expect(
      detectSemanticMergeConflicts([
        { nodeId: "w1", diff: w1 },
        { nodeId: "w2", diff: w2 },
      ]),
    ).toEqual([]);
  });
});
