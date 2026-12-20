import { describe, expect, test } from "bun:test";
import {
  BOUNDED_CONTEXTS,
  CAPABILITY_CATALOG,
  isBoundedContext,
  listCapabilities,
  renderCapabilitiesText,
  resolveDomainVerb,
} from "./capabilities";

describe("DDD Capability Catalog", () => {
  test("covers all 11 bounded contexts with unique (domain, verb) ids", () => {
    const seen = new Set<string>();
    const domains = new Set<string>();
    for (const entry of CAPABILITY_CATALOG) {
      expect(seen.has(entry.id)).toBe(false);
      seen.add(entry.id);
      domains.add(entry.domain);
      if (entry.mcpTool) {
        expect(entry.mcpTool.startsWith("shipwright_")).toBe(true);
      }
    }
    for (const ctx of BOUNDED_CONTEXTS) {
      expect(domains.has(ctx)).toBe(true);
    }
  });

  test("filters by domain, mcpOnly, and sideEffects", () => {
    const quality = listCapabilities({ domain: "quality" });
    expect(quality.length).toBeGreaterThanOrEqual(8);
    expect(quality.every((c) => c.domain === "quality")).toBe(true);

    const mcp = listCapabilities({ mcpOnly: true });
    expect(mcp.length).toBeGreaterThanOrEqual(20);
    expect(mcp.every((c) => Boolean(c.mcpTool))).toBe(true);

    const readOnly = listCapabilities({ sideEffects: "read-only" });
    expect(readOnly.every((c) => c.sideEffects === "read-only")).toBe(true);
  });

  test("resolves domain + verb and renders human summary", () => {
    expect(isBoundedContext("delivery")).toBe(true);
    expect(isBoundedContext("nope")).toBe(false);
    const guard = resolveDomainVerb("governance", "guard");
    expect(guard?.command).toBe("guard");
    expect(guard?.subcommand).toBe("synthesize");
    expect(resolveDomainVerb("governance", "nonexistent")).toBeNull();

    const text = renderCapabilitiesText(listCapabilities({ domain: "governance" }));
    expect(text).toContain("[governance]");
    expect(text).toContain("mcp:shipwright_guard_synthesize");
  });
});
