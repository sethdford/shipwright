import { describe, expect, it } from "bun:test";
import { classifyChangePath, evaluateReviewByException } from "./review-by-exception";

describe("evaluateReviewByException (v7.0 Pillar 3)", () => {
  it("approves zero_human_review for pure implementation changes", () => {
    const res = evaluateReviewByException([
      "src/contexts/delivery/domain/helper.ts",
      "src/contexts/delivery/domain/helper.test.ts",
    ]);
    expect(res.mode).toBe("zero_human_review");
    expect(res.zeroHumanReviewEligible).toBe(true);
    expect(res.exceptionFiles).toHaveLength(0);
  });

  it("requires human exception for specs, verification kernel, and irreversible boundaries", () => {
    expect(classifyChangePath("docs/adr/0031-v7.md").plane).toBe("specification");
    expect(classifyChangePath("src/contexts/quality/domain/pcc-kernel.ts").plane).toBe(
      "verification_kernel",
    );
    expect(classifyChangePath("src/adapters/durability/postgres/schema.ts").plane).toBe(
      "irreversible_side_effect",
    );

    const res = evaluateReviewByException([
      "src/contexts/delivery/domain/helper.ts",
      "src/shared/kernel/ports.ts",
      ".github/workflows/ts-check.yml",
    ]);
    expect(res.mode).toBe("human_exception_required");
    expect(res.zeroHumanReviewEligible).toBe(false);
    expect(res.exceptionFiles).toHaveLength(2);
  });

  it("fails closed when given an empty file list", () => {
    const res = evaluateReviewByException([]);
    expect(res.zeroHumanReviewEligible).toBe(false);
  });
});
