import { describe, expect, test } from "bun:test";
import {
  BOUNDED_CONTEXTS,
  CAPABILITY_CATALOG,
  isBoundedContext,
  listCapabilities,
  renderCapabilitiesMarkdown,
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
    expect(quality.length).toBeGreaterThanOrEqual(6);
    expect(quality.every((c) => c.domain === "quality")).toBe(true);

    const mcp = listCapabilities({ mcpOnly: true });
    expect(mcp).toHaveLength(8);
    expect(mcp.every((c) => Boolean(c.mcpTool))).toBe(true);

    const readOnly = listCapabilities({ sideEffects: "read-only" });
    expect(readOnly.every((c) => c.sideEffects === "read-only")).toBe(true);
  });

  test("resolves domain + verb and renders human summary", () => {
    expect(isBoundedContext("delivery")).toBe(true);
    expect(isBoundedContext("nope")).toBe(false);
    const trust = resolveDomainVerb("delivery", "trust");
    expect(trust?.command).toBe("trust");
    expect(resolveDomainVerb("learning", "memory-graph")?.subcommand).toBe("graph");
    expect(resolveDomainVerb("governance", "nonexistent")).toBeNull();

    const text = renderCapabilitiesText(listCapabilities({ domain: "intelligence" }));
    expect(text).toContain("[intelligence]");
    expect(text).toContain("mcp:shipwright_algo_evolve");
  });

  test("renders Markdown table with expected header, row count, MCP tool column, and empty state", () => {
    const entries = listCapabilities({ domain: "intelligence" });
    const md = renderCapabilitiesMarkdown(entries);
    const lines = md.split("\n");
    expect(lines[0]).toBe("| Domain | Verb | CLI Command | MCP Tool | Side Effects | Summary |");
    expect(lines[1]).toBe("| --- | --- | --- | --- | --- | --- |");
    expect(lines).toHaveLength(entries.length + 2);
    expect(md).toContain(
      "| intelligence | evolve | `sw model-route evolve` | `shipwright_algo_evolve` |",
    );
    expect(md).toContain("| intelligence | cost | `sw cost` | — | read-only |");

    const fullMd = renderCapabilitiesMarkdown(CAPABILITY_CATALOG);
    expect(fullMd.split("\n")).toHaveLength(CAPABILITY_CATALOG.length + 2);

    const emptyMd = renderCapabilitiesMarkdown([]);
    expect(emptyMd.split("\n")).toEqual([
      "| Domain | Verb | CLI Command | MCP Tool | Side Effects | Summary |",
      "| --- | --- | --- | --- | --- | --- |",
    ]);
  });
});
