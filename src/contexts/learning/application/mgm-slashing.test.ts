import { describe, expect, test } from "bun:test";
import { buildMgmInputs } from "./mgm-archive";

describe("MGM archive automatic negative-EV slashing", () => {
  test("automatically slashes variants with spec_gaming or vacuous_spec failure classes", () => {
    const { archive } = buildMgmInputs(
      [
        {
          backboneModel: "sonnet",
          sample: { runId: "r1", variant: "cheater", passed: true },
        },
        {
          backboneModel: "sonnet",
          sample: {
            runId: "r2",
            variant: "cheater",
            passed: false,
            failureClass: "spec_gaming",
          },
        },
        {
          backboneModel: "gemini-2.5-pro",
          sample: { runId: "r3", variant: "honest", passed: true },
        },
      ],
      [],
    );
    const cheater = archive.find((g) => g.lineageId === "cheater");
    const honest = archive.find((g) => g.lineageId === "honest");
    expect(cheater).toBeDefined();
    expect(honest).toBeDefined();
    // 50% pass rate slashed by 35 -> 15
    expect(cheater?.fitness).toBe(15);
    expect(cheater?.promptDirectives).toContain("[slashed:spec_gaming]");
    expect(honest?.fitness).toBe(100);
    expect(honest?.promptDirectives.some((d) => d.startsWith("[slashed:"))).toBe(false);
  });
});
