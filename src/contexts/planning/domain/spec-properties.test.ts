import { describe, expect, test } from "bun:test";
import { extractSpecInvariants, synthesizePropertyTestFile } from "./spec-properties";

describe("spec-to-property invariant synthesis", () => {
  test("extracts numeric bounds, forbidden, required, and acceptance invariants", () => {
    const spec = [
      "# Rate Limiter Spec",
      "- Response latency must stay within 250ms under load",
      "- Retry backoff must be between 10 and 300 seconds",
      "- Queue depth must have at least 1 active worker",
      "- Worker must never expose GH_TOKEN to agent subprocesses",
      "- API responses must always preserve idempotency keys",
      "- [ ] Returns HTTP 429 with Retry-After header when throttled",
    ].join("\n");

    const invs = extractSpecInvariants(spec);
    expect(invs.map((i) => i.kind)).toEqual([
      "numeric_bound",
      "numeric_bound",
      "numeric_bound",
      "forbidden",
      "required",
      "acceptance",
    ]);
    expect(invs[0]?.operator).toBe("<=");
    expect(invs[0]?.boundA).toBe(250);
    expect(invs[1]?.operator).toBe("between");
    expect(invs[1]?.boundB).toBe(300);

    const code = synthesizePropertyTestFile("rate-limiter.md", invs);
    expect(code).toContain('import { describe, expect, test } from "bun:test";');
    expect(code).toContain("toBeLessThanOrEqual(250)");
    expect(code).toContain("INV-6 [acceptance]");
  });
});
