import { describe, expect, test } from "bun:test";
import { parseIssueText } from "./issue-text";

describe("parseIssueText", () => {
  test("reads plain text and JSON, with labels as a list, as objects or with commas", () => {
    expect(parseIssueText("Fix login\n\nIt hangs")).toEqual({
      title: "Fix login",
      body: "It hangs",
      labels: [],
    });
    const json = (labels: unknown) =>
      parseIssueText(JSON.stringify({ title: "T", body: "B", labels }));
    expect(json("bug, size/L")).toEqual({ title: "T", body: "B", labels: ["bug", "size/L"] });
    expect(json([{ name: "bug" }, "docs", null, 3]).labels).toEqual(["bug", "docs"]);
  });

  test("text that only looks like JSON stays text", () => {
    expect(parseIssueText("{oops").title).toBe("{oops");
    expect(parseIssueText('{"name":"x"}').title).toBe('{"name":"x"}');
  });
});
