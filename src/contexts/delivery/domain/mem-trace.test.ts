import { describe, expect, test } from "bun:test";
import {
  anchorsFromHashes,
  emptyMemTrace,
  reconcileMemTrace,
  recordMemoryTrace,
  renderMemTraceSection,
} from "./mem-trace";

describe("MemTrace State-Consistent Provenance Memory Graph (arXiv:2610.04838)", () => {
  test("invalidates traces anchored to modified or deleted files while preserving unaffected traces", () => {
    let graph = emptyMemTrace();
    graph = recordMemoryTrace(graph, {
      iteration: 1,
      kind: "test_signal",
      anchors: anchorsFromHashes({ "src/auth.ts": "aaa1111", "src/math.ts": "bbb2222" }),
      summary: "auth.ts threw NullPointerError on missing token",
    });
    graph = recordMemoryTrace(graph, {
      iteration: 1,
      kind: "observation",
      anchors: anchorsFromHashes({ "src/math.ts": "bbb2222" }),
      summary: "math.ts add() is pure and passes all unit tests",
    });
    expect(graph.totalRecorded).toBe(2);
    expect(graph.totalInvalidated).toBe(0);

    // Edit src/auth.ts in iteration 2 -> first trace becomes stale, second stays valid.
    graph = reconcileMemTrace(graph, { "src/auth.ts": "ccc3333", "src/math.ts": "bbb2222" }, 2);
    expect(graph.totalInvalidated).toBe(1);
    expect(graph.nodes[0]?.valid).toBe(false);
    expect(graph.nodes[0]?.invalidatedByPath).toBe("src/auth.ts");
    expect(graph.nodes[0]?.invalidatedAtIteration).toBe(2);
    expect(graph.nodes[1]?.valid).toBe(true);

    // Delete src/math.ts in iteration 3 -> second trace also evicted.
    graph = reconcileMemTrace(graph, { "src/math.ts": "__DELETED__" }, 3);
    expect(graph.totalInvalidated).toBe(2);
    expect(graph.nodes[1]?.valid).toBe(false);
    expect(graph.nodes[1]?.invalidatedByPath).toBe("src/math.ts");
  });

  test("renders valid anchored traces and explicit eviction warnings for stale pre-edit facts", () => {
    let graph = emptyMemTrace();
    graph = recordMemoryTrace(graph, {
      iteration: 1,
      kind: "critic_defect",
      anchors: [{ path: "src/a.ts", hash: "1111111" }],
      summary: "missing null check on payload",
    });
    graph = reconcileMemTrace(graph, { "src/a.ts": "2222222" }, 2);
    graph = recordMemoryTrace(graph, {
      iteration: 2,
      kind: "test_signal",
      anchors: [{ path: "src/a.ts", hash: "2222222" }],
      summary: "tests pass after adding null guard",
    });

    const rendered = renderMemTraceSection(graph);
    expect(rendered).toContain("Provenance Memory (MemTrace: 1 valid, 1 stale evicted)");
    expect(rendered).toContain("src/a.ts@2222222");
    expect(rendered).toContain("Stale traces evicted");
    expect(rendered).toContain("missing null check on payload");
    expect(rendered).toContain("invalidated at iter 2 by `src/a.ts`");
  });

  test("deduplicates identical active traces and bounds graph size", () => {
    let graph = emptyMemTrace();
    graph = recordMemoryTrace(graph, {
      iteration: 1,
      kind: "observation",
      anchors: [],
      summary: "same fact",
    });
    graph = recordMemoryTrace(graph, {
      iteration: 2,
      kind: "observation",
      anchors: [],
      summary: "same fact",
    });
    expect(graph.nodes.length).toBe(1);
    for (let i = 0; i < 40; i++) {
      graph = recordMemoryTrace(graph, {
        iteration: i + 3,
        kind: "hypothesis",
        anchors: [],
        summary: `unique hypothesis ${i}`,
      });
    }
    expect(graph.nodes.length).toBeLessThanOrEqual(24);
  });
});
