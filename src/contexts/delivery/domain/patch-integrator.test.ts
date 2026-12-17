import { describe, expect, test } from "bun:test";
import { integrateWorkerPatches, parseUnifiedDiffFiles } from "./patch-integrator";

const diffFor = (path: string, start = 1, count = 3) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -${start},${count} +${start},${count + 1} @@\n+added\n`;

describe("patch-integrator", () => {
  test("merges clean disjoint patches in deterministic order", () => {
    const report = integrateWorkerPatches(
      [
        { nodeId: "w2", role: "builder", ownedPaths: ["src/ui"], diff: diffFor("src/ui/view.ts") },
        {
          nodeId: "w1",
          role: "builder",
          ownedPaths: ["src/api"],
          diff: diffFor("src/api/auth.ts"),
        },
      ],
      { lockedHoldoutPaths: ["tests/holdout/"] },
    );
    expect(report.clean).toBe(true);
    expect(report.orderedPatches.map((p) => p.nodeId)).toEqual(["w1", "w2"]);
    expect(report.mergedFiles).toEqual(["src/api/auth.ts", "src/ui/view.ts"]);
  });

  test("fails closed on overlapping hunks, path ownership escape, read-only edit, and holdout tampering", () => {
    expect(parseUnifiedDiffFiles(diffFor("src/a.ts", 10, 5))[0]?.hunks).toEqual([
      { startLine: 10, endLine: 14 },
    ]);

    const conflict = integrateWorkerPatches([
      { nodeId: "w1", role: "builder", ownedPaths: ["src"], diff: diffFor("src/shared.ts", 10, 5) },
      { nodeId: "w2", role: "builder", ownedPaths: ["src"], diff: diffFor("src/shared.ts", 12, 4) },
    ]);
    expect(conflict.clean).toBe(false);
    expect(conflict.conflicts[0]?.reason).toBe("overlapping_hunk");

    const escapeReport = integrateWorkerPatches(
      [
        {
          nodeId: "w1",
          role: "builder",
          ownedPaths: ["src/api"],
          diff: diffFor("src/billing/charge.ts"),
        },
        {
          nodeId: "audit",
          role: "security-specialist",
          ownedPaths: [],
          readOnly: true,
          diff: diffFor("src/api/auth.ts"),
        },
        {
          nodeId: "cheater",
          role: "builder",
          ownedPaths: ["tests"],
          diff: diffFor("tests/holdout/spec.test.ts"),
        },
      ],
      { lockedHoldoutPaths: ["tests/holdout"] },
    );
    expect(escapeReport.clean).toBe(false);
    expect(escapeReport.escapes.map((e) => e.reason).sort()).toEqual([
      "holdout_tampered",
      "outside_owned_paths",
      "read_only_worker_modified_file",
    ]);
  });
});
