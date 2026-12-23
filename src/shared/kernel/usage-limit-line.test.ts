import { describe, expect, test } from "bun:test";
import { usageLimitLine, usageLimitMarked } from "./usage-limit-line";

describe("usage limit line", () => {
  test("round-trips the model's message on one line", () => {
    const line = usageLimitLine("5-hour limit reached\n– resets 3pm (UTC)", "  ");
    expect(line).toBe("  ⏸ Claude usage limit: 5-hour limit reached – resets 3pm (UTC)");
    expect(usageLimitMarked(`x\n${line}\ny`)).toBe("5-hour limit reached – resets 3pm (UTC)");
  });

  test("only a line of Shipwright's own counts, and the last one wins", () => {
    expect(usageLimitMarked(`  Agent: error — ${usageLimitLine("a")}`)).toBeNull();
    expect(usageLimitMarked("no limit here")).toBeNull();
    expect(usageLimitMarked(`${usageLimitLine("a")}\n  ${usageLimitLine("b")}`)).toBe("b");
  });
});
