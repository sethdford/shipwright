import { describe, expect, test } from "bun:test";
import { generateHexSecret, parseWebhookEvent } from "./webhook";

const parse = (event: string, data: unknown) => parseWebhookEvent(event, JSON.stringify(data));

describe("integrations webhook domain", () => {
  test("generates hex secrets", () => {
    expect(generateHexSecret(new Uint8Array([0, 15, 255]))).toBe("000fff");
  });

  test("an issue that got a label wakes the daemon, whatever the label is called", () => {
    const data = {
      action: "labeled",
      issue: { number: 42 },
      label: { name: "agent:go" },
      repository: { full_name: "test/repo" },
    };
    expect(parse("issues", data)).toEqual({
      event: "issues",
      action: "labeled",
      repository: "test/repo",
      issue: 42,
      label: "agent:go",
      wakes: true,
    });
  });

  test("a pull request wakes it when it closes, not when it opens", () => {
    const closed = parse("pull_request", { action: "closed", pull_request: { number: 7 } });
    expect(closed).toMatchObject({ issue: 7, wakes: true });
    expect(parse("pull_request", { action: "opened" })?.wakes).toBe(false);
  });

  test("other events are known but change nothing", () => {
    expect(parse("ping", { zen: "Keep it" })?.wakes).toBe(false);
    expect(parse("issues", { action: "assigned" })?.wakes).toBe(false);
    expect(parse("constructor", { action: "name" })?.wakes).toBe(false);
  });

  test("what is not a JSON object is refused", () => {
    for (const raw of ["not-json", "[]", "null", "7"]) {
      expect(parseWebhookEvent("issues", raw)).toBeNull();
    }
  });

  test("text from GitHub stays on one short line", () => {
    const summary = parse("issues", { action: `a\nb${"x".repeat(500)}` });
    expect(summary?.action).toHaveLength(200);
    expect(summary?.action.startsWith("a b")).toBe(true);
  });
});
