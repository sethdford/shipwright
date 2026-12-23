import { expect, test } from "bun:test";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok } from "../../../shared/kernel/result";
import { untilGithubAnswers } from "./pipeline-github-patience";
import type { StageContext } from "./pipeline-stage-intake";

/** Asks something that fails with `kind` for `failures` times, and then works. */
async function ask(kind: AdapterError["kind"], failures: number) {
  const slept: number[] = [];
  const said: string[] = [];
  const sleep = async (ms: number) => void slept.push(ms);
  const emit = (line: string) => said.push(line);
  const ctx = { ports: { sleep }, emit } as unknown as StageContext;
  let left = failures;
  const answer = await untilGithubAnswers(ctx, async () =>
    left-- > 0 ? err({ kind, message: "rate limit" }) : ok("open"),
  );
  return { answer, slept, said };
}

test("waits longer each time, and says so", async () => {
  const { answer, slept, said } = await ask("transient", 2);
  expect(answer).toEqual(ok("open"));
  expect(slept).toEqual([5_000, 30_000]);
  expect(said[0]).toContain("(rate limit); asking again in 5 s");
});

test("gives up after about a minute and a half", async () => {
  const { answer, slept } = await ask("transient", 9);
  expect(answer.ok).toBe(false);
  expect(slept).toEqual([5_000, 30_000, 60_000]);
});

test("an answer that will not change is not asked for again", async () => {
  const { answer, slept } = await ask("auth", 1);
  expect(answer.ok).toBe(false);
  expect(slept).toEqual([]);
});
