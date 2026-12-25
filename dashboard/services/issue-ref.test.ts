import { describe, expect, it } from "vitest";
import { issueInPath, issueLabel, issueNumber, issueRepo, parseIssueRef } from "./issue-ref.js";

describe("the name of an issue", () => {
  it("is a number, or a number in a repository", () => {
    expect(parseIssueRef("5")).toBe(5);
    expect(parseIssueRef("#5")).toBe(5);
    expect(parseIssueRef(5)).toBe(5);
    expect(parseIssueRef("acme/web#5")).toBe("acme/web#5");
    expect(parseIssueRef("my-folder#5")).toBe("my-folder#5");
  });

  it("is refused when it could be something else to a command", () => {
    const bad = ["", "0", "-1", "abc", "--help#5", "-x/web#5", "../etc#5", "a/b/c#5", "a/b#5#6", "a/b#", "a b#5", null, {}];
    for (const text of bad) expect(parseIssueRef(text)).toBeNull();
  });

  it("is read from a path", () => {
    expect(issueInPath("/api/pipeline/acme%2Fweb%235/diff")).toBe("acme/web#5");
    expect(issueInPath("/api/pipeline/7")).toBe(7);
    expect(issueInPath("/api/pipeline/%E0%A4%A")).toBeNull();
  });

  it("gives its number, its repository and what a person calls it", () => {
    expect([issueNumber("acme/web#5"), issueNumber(5)]).toEqual([5, 5]);
    expect([issueRepo("acme/web#5"), issueRepo("my-folder#5"), issueRepo(5)]).toEqual(["acme/web", undefined, undefined]);
    expect([issueLabel("acme/web#5"), issueLabel(5)]).toEqual(["acme/web#5", "#5"]);
  });
});
