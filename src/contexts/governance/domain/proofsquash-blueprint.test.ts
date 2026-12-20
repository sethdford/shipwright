import { describe, expect, test } from "bun:test";
import {
  compileExceptionReviewBlueprint,
  type ProofDagNode,
  squashProofDag,
} from "./proofsquash-blueprint";

describe("ProofSquash Minimal Review Blueprint Compiler (ai-research Track 40)", () => {
  test("slices dead nodes, contracts single-use helper chains, and computes dominator cutset", () => {
    const nodes: ProofDagNode[] = [
      {
        id: "PR_MERGE",
        label: "Merge authorization target",
        kind: "root_target",
        deps: ["h1"],
        critical: true,
      },
      { id: "h1", label: "Single-use wrapper 1", kind: "helper", deps: ["h2"] },
      { id: "h2", label: "Single-use wrapper 2", kind: "helper", deps: ["INV_AUTH"] },
      {
        id: "INV_AUTH",
        label: "HMAC signature invariant",
        kind: "invariant",
        deps: ["Z3_PROOF"],
        critical: true,
      },
      { id: "Z3_PROOF", label: "Z3 SMT certificate", kind: "evidence", deps: [] },
      { id: "DEAD_1", label: "Unreferenced scratch helper", kind: "helper", deps: ["DEAD_2"] },
      { id: "DEAD_2", label: "Unreferenced leaf", kind: "helper", deps: [] },
    ];
    const bp = squashProofDag(nodes, ["PR_MERGE"]);
    expect(bp.originalNodeCount).toBe(7);
    expect(bp.deadNodesSliced).toEqual(["DEAD_1", "DEAD_2"]);
    expect(bp.skeletonNodes.map((n) => n.id)).toEqual(["PR_MERGE", "INV_AUTH", "Z3_PROOF"]);
    expect(bp.contractedChains).toEqual([{ kept: "PR_MERGE", absorbed: ["h1", "h2"] }]);
    expect(bp.dominatorCutset).toEqual(["PR_MERGE", "INV_AUTH", "Z3_PROOF"]);
    expect(bp.compressionPct).toBe(57);
    expect(bp.markdown).toContain("## ProofSquash Minimal Review Blueprint");
    expect(bp.markdown).toContain("57% reduction");
  });

  test("compiles a review blueprint for G7_REVIEW_EXCEPTION escalated PR files", () => {
    const bp = compileExceptionReviewBlueprint(
      [
        "src/contexts/quality/domain/pcc-kernel.ts",
        "src/contexts/quality/domain/pcc-kernel.test.ts",
        "src/shared/util.ts",
      ],
      [
        {
          path: "src/contexts/quality/domain/pcc-kernel.ts",
          category: "verification_kernel",
          reason: "Trusted computing base kernel edit",
        },
      ],
    );
    expect(bp.dominatorCutset).toContain("src/contexts/quality/domain/pcc-kernel.ts");
    expect(bp.markdown).toContain("pcc-kernel.ts");
  });
});
