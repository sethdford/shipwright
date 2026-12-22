import { describe, expect, test } from "bun:test";
import type { ProcessResult } from "../../shared/kernel/ports";
import { askingAgain, isGhRead } from "./gh-read-retry";

const answer = (exitCode: number, stderr = "", timedOut = false): ProcessResult => ({
  ...{ exitCode, stderr, timedOut },
  stdout: exitCode === 0 ? "ok" : "",
});
const DOWN = answer(1, "error connecting to api.github.com\ncheck your internet connection");

async function ask(argv: string, answers: ProcessResult[], abort?: AbortSignal) {
  const waits: number[] = [];
  let calls = 0;
  const run = async () => answers[Math.min(calls++, answers.length - 1)] ?? DOWN;
  const request = { argv: argv.split(" "), ...(abort ? { abort } : {}) };
  const result = await askingAgain(request, run, async (ms) => waits.push(ms));
  return { result, calls, waits };
}

describe("asking GitHub again", () => {
  test("a question that did not reach GitHub is asked up to three times", async () => {
    const second = await ask("gh pr view 1 --json state", [DOWN, answer(0)]);
    expect(second).toMatchObject({ calls: 2, waits: [1_000], result: { exitCode: 0 } });
    const never = await ask("gh api user", [DOWN]);
    expect(never).toMatchObject({ calls: 3, waits: [1_000, 4_000], result: { exitCode: 1 } });
  });

  test("a write, another program, an answer, a refusal and a slow call are not repeated", async () => {
    for (const argv of ["gh pr merge 1", "gh api -X POST repos/a/b/issues", "git fetch"]) {
      expect((await ask(argv, [DOWN])).calls).toBe(1);
    }
    for (const once of [
      answer(0, "HTTP 502"),
      answer(1, "HTTP 404: Not Found"),
      answer(1, "API rate limit exceeded"),
      answer(1, "timed out", true),
    ]) {
      expect((await ask("gh pr list", [once])).calls).toBe(1);
    }
  });

  test("a run that is being stopped does not ask again", async () => {
    expect((await ask("gh pr list", [DOWN], AbortSignal.abort())).calls).toBe(1);
  });

  test("tells a question from a write", () => {
    const reads = [
      "gh issue list --state open",
      "gh pr diff 3",
      "gh api repos/a/b/pulls/1 --jq .state",
      "gh api -X GET search/issues -f q=x",
      "gh api --method=get repos/a/b",
      "gh search issues x",
    ];
    const writes = [
      "gh issue edit 1 --add-label x",
      "gh pr create",
      "gh api graphql -f query=mutation",
      "gh api repos/a/b/issues --input -",
      "gh api repos/a/b/issues --field=title=x",
      "gh api --method PATCH repos/a/b",
      "gh auth status",
      "git status",
    ];
    expect(reads.filter((c) => !isGhRead(c.split(" ")))).toEqual([]);
    expect(writes.filter((c) => isGhRead(c.split(" ")))).toEqual([]);
  });
});
