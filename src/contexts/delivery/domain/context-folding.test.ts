import { describe, expect, test } from "bun:test";
import {
  emptyFoldedMemory,
  extractErrorSignature,
  foldIterationMemory,
  recordCriticConstraints,
  renderFoldedMemory,
} from "./context-folding";

describe("Trajectory-Informed Context Folding (arXiv:2610.37120)", () => {
  test("extractErrorSignature strips ANSI and picks first concrete error line", () => {
    const raw =
      "\u001b[32mok\u001b[0m\nrunning tests...\n\u001b[31merror: Expected 2, got 1\u001b[0m\ntail";
    expect(extractErrorSignature(raw)).toBe("error: Expected 2, got 1");
  });

  test("renders empty on iteration 0 and bounds attempts, ruledOut, and constraints", () => {
    let mem = emptyFoldedMemory();
    expect(renderFoldedMemory(mem)).toBe("");

    for (let i = 1; i <= 8; i++) {
      mem = foldIterationMemory(mem, {
        iteration: i,
        insertions: i % 2 === 0 ? 0 : i * 5,
        testsPassed: false,
        testOutput: "FAIL src/foo.test.ts: AssertionError: expected true",
        agentSummary: `attempt ${i}`,
        secretLeaks: i === 2 ? ["blast-radius deletion guard"] : [],
      });
    }
    mem = recordCriticConstraints(mem, ["src/foo.ts:12 missing null check"]);

    expect(mem.attempts.length).toBe(6);
    expect(mem.attempts[0]?.iteration).toBe(3);
    expect(mem.ruledOut.some((r) => r.includes("Repeating failure"))).toBe(true);
    expect(mem.ruledOut.some((r) => r.includes("Zero-diff"))).toBe(true);
    expect(mem.activeConstraints.some((c) => c.includes("blast-radius"))).toBe(true);
    expect(mem.activeConstraints.some((c) => c.includes("missing null check"))).toBe(true);

    const md = renderFoldedMemory(mem);
    expect(md).toContain("Recent iterations (compressed):");
    expect(md).toContain("Ruled-out / repeating traps:");
    expect(md).toContain("Active constraints to satisfy:");
  });
});
