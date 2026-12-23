import { describe, expect, test } from "bun:test";
import { sampleDecomposeAnalysis } from "../../../testing/decompose-sample";
import {
  analyzeCriticalPath,
  parseDecomposeAnalysis,
  parseDecomposeArgs,
  topoSortSubtasks,
  validateDecomposeDag,
  visualizeDecomposeDag,
} from "./decompose";

describe("decompose domain", () => {
  test("validates acyclic DAGs, rejects cycles, and computes waves & critical path", () => {
    const analysis = sampleDecomposeAnalysis(42);
    expect(validateDecomposeDag(analysis)).toEqual({ valid: true });
    const sorted = topoSortSubtasks(analysis);
    expect(sorted.ok && sorted.value.max_wave).toBe(3);
    expect(sorted.ok && sorted.value.waves.map((w) => w.tasks)).toEqual([[0], [1], [2]]);

    const cp = analyzeCriticalPath(analysis);
    expect(cp.critical_path_hours).toBe(12);
    expect(cp.bottleneck_tasks.length).toBe(1);
    expect(cp.bottleneck_tasks[0]?.index).toBe(1);

    const cyclic = {
      ...analysis,
      subtasks: [
        { title: "A", description: "", depends_on: [1], estimated_hours: 2 },
        { title: "B", description: "", depends_on: [0], estimated_hours: 2 },
      ],
    };
    expect(validateDecomposeDag(cyclic).valid).toBe(false);
  });

  test("renders text and mermaid DAG visualizations and parses CLI args", () => {
    const analysis = sampleDecomposeAnalysis(42);
    expect(visualizeDecomposeDag(analysis, "text")).toContain("Dependencies DAG - Issue 42");
    expect(visualizeDecomposeDag(analysis, "mermaid")).toContain("task0 --> task1");
    expect(parseDecomposeAnalysis(JSON.stringify(analysis)).ok).toBe(true);
    expect(parseDecomposeArgs(["schedule", "a.json", "42"]).ok).toBe(true);
    expect(parseDecomposeArgs(["bogus"]).ok).toBe(false);
  });
});
