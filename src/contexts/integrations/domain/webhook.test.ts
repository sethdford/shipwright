import { describe, expect, test } from "bun:test";
import { generateHexSecret, isValidRepoSlug, parseWebhookEvent } from "./webhook";

describe("integrations webhook domain", () => {
  test("validates repo slugs and generates hex secrets", () => {
    expect(isValidRepoSlug("sethdford/shipwright")).toBe(true);
    expect(isValidRepoSlug("invalid format")).toBe(false);
    const hex = generateHexSecret(new Uint8Array([0, 15, 255]));
    expect(hex).toBe("000fff");
  });

  test("parses GitHub labeled issue events for dispatch", () => {
    const ev = parseWebhookEvent(
      "issues",
      '{"action":"labeled","issue":{"number":42},"label":{"name":"shipwright"},"repository":{"full_name":"test/repo"}}',
    );
    expect(ev?.shouldDispatch).toBe(true);
    expect(ev?.issueNumber).toBe(42);
    expect(parseWebhookEvent("issues", "not-json")).toBeNull();
  });
});
