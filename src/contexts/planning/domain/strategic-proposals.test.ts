import { expect, test } from "bun:test";
import { parseStrategicProposals } from "./strategic-proposals";

test("parses strategic proposals", () => {
  const parsed = parseStrategicProposals(
    "ISSUE_TITLE: Test improvement\nPRIORITY: P1\nCOMPLEXITY: standard\nSTRATEGY_AREA: P0: Reliability\nDESCRIPTION: Fix it\nACCEPTANCE: - Tests pass\n---",
  );
  expect(parsed).toHaveLength(1);
  expect(parsed[0]?.title).toBe("Test improvement");
});
