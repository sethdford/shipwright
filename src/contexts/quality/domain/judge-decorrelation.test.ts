import { describe, expect, test } from "bun:test";
import { decorrelatedJudgeModel, isDecorrelated, swappedPositions } from "./judge-decorrelation";

describe("judge-decorrelation (#8819)", () => {
  test("selects a different model family alias from the builder model", () => {
    expect(decorrelatedJudgeModel("opus")).toBe("sonnet");
    expect(decorrelatedJudgeModel("sonnet")).toBe("opus");
    expect(decorrelatedJudgeModel("haiku")).toBe("sonnet");
    expect(decorrelatedJudgeModel("tier-opus-v1")).toBe("sonnet");
    expect(decorrelatedJudgeModel("tier-sonnet-v1")).toBe("opus");
    expect(decorrelatedJudgeModel("external-model")).toBe("sonnet");
    for (const m of ["opus", "sonnet", "haiku", "tier-opus-v1", "tier-sonnet-v1"]) {
      expect(isDecorrelated(m, decorrelatedJudgeModel(m))).toBe(true);
    }
    expect(isDecorrelated("tier-opus-v1", "opus")).toBe(false);
  });

  test("generates both forward and reversed presentation orders", () => {
    expect(swappedPositions("A", "B")).toEqual({
      forward: ["A", "B"],
      reverse: ["B", "A"],
    });
  });
});
