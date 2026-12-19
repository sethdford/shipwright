import { describe, expect, test } from "bun:test";
import { evaluateDeletionBlastRadius } from "./loop-state";

describe("evaluateDeletionBlastRadius (#8950)", () => {
  test("blocks mass unexpected deletions when task does not imply deletion", () => {
    const hugeDeleteDiff = Array.from({ length: 450 }, (_, i) => `-const line${i} = ${i};`).join(
      "\n",
    );
    const res = evaluateDeletionBlastRadius(hugeDeleteDiff, "Fix off-by-one bug in parser");
    expect(res.blocked).toBe(true);
    expect(res.deletedLines).toBe(450);
    expect(res.reason).toContain("blast-radius deletion guard");
  });

  test("allows intentional retire/cleanup tasks under relaxed threshold and normal diffs", () => {
    const deleteDiff = Array.from({ length: 450 }, (_, i) => `-const old${i} = ${i};`).join("\n");
    expect(evaluateDeletionBlastRadius(deleteDiff, "Retire legacy bash script").blocked).toBe(
      false,
    );
    expect(evaluateDeletionBlastRadius("-old\n+new\n", "Fix bug").blocked).toBe(false);
  });
});
