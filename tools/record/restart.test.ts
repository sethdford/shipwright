import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type RetroCause, renderRetroIssue } from "../../src/contexts/learning";
import type { GitHubGet } from "./collect";
import { findRestart, restartMark } from "./restart";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const FIXED = "2026-12-27T10:00:00Z";
const HOLD = ["auto-patrol", "shipwright-stuck", "shipwright-failed", "shipwright-infra-issue"];
const bot = { login: "github-actions[bot]", type: "Bot" };

const cause: RetroCause = {
  ...{ id: "af7279ec", stage: "pr", reason: "push rejected\non #999", outcome: "failed" },
  ...{ runs: [{ runId: "run-1", issue: 7, ghRunId: "51" }], fixable: true, lastEpoch: 1 },
};
const fix = {
  ...{ number: 90, state_reason: "completed", closed_at: FIXED, user: bot },
  body: renderRetroIssue(cause).body,
};
const said = (body: string, created_at = "2026-12-27T08:00:00Z", user = bot) => ({
  ...{ body, created_at, user },
});
const failed = said("<!-- SHIPWRIGHT-RESULT: 1:pr:51 -->");

interface Story {
  readonly fix?: object;
  readonly state?: string;
  readonly labels?: readonly string[];
  readonly comments?: readonly object[];
}

function ask(s: Story = {}) {
  const get: GitHubGet = async (path) => {
    if (path.includes("/issues?")) return [{ ...fix, ...s.fix }];
    if (path.includes("/issues/7/comments")) return s.comments ?? [failed];
    if (path.endsWith("/issues/7"))
      return { state: s.state ?? "open", labels: (s.labels ?? []).map((name) => ({ name })) };
    throw new Error(`not expected: ${path}`);
  };
  return findRestart(get, "o/r", HOLD, NOW);
}

describe("a stopped issue runs again once its fault is fixed (ADR-0091)", () => {
  test("names the issue, its failed run and the fix", async () => {
    expect(await ask()).toEqual({ issue: 7, run: 51, fix: 90 });
    expect((await ask({ labels: ["shipwright-failed"] }))?.issue).toBe(7);
  });

  test("only once for each fix, and not when the issue moved on", async () => {
    const stories: Story[] = [
      { comments: [failed, said(restartMark(90))] },
      { comments: [failed, said("<!-- SHIPWRIGHT-RESULT: 0:merge:52 -->")] },
      { comments: [said("<!-- SHIPWRIGHT-RESULT: 1:pr:51 -->", "2026-12-27T11:00:00Z")] },
      { comments: [] },
      { state: "closed" },
      { labels: ["shipwright-stuck"] },
      { labels: ["claimed:laptop"] },
    ];
    for (const s of stories) expect(await ask(s)).toBeNull();
  });

  test("believes only the bot, and only a fix that was made", async () => {
    const person = { login: "eve", type: "User" };
    const stories: Story[] = [
      { fix: { state_reason: "not_planned" } },
      { fix: { user: person } },
      { fix: { body: "Runs:\n- run `x` on #7" } },
      { fix: { closed_at: "2026-11-01T00:00:00Z" } },
      { comments: [said("<!-- SHIPWRIGHT-RESULT: 1:pr:51 -->", undefined, person)] },
    ];
    for (const s of stories) expect(await ask(s)).toBeNull();
  });

  test("the workflow leaves the same mark that this looks for", () => {
    const file = join(import.meta.dir, "../../.github/workflows/shipwright-retro.yml");
    expect(readFileSync(file, "utf8")).toContain(restartMark(90).replace("fix=90", "fix=$FIX"));
  });
});
