import { describe, expect, it } from "vitest";
import { createFeedReader } from "./factory-feed";

const answer = (total: number) =>
  JSON.stringify({ daemon: null, costs: { total_usd: total, today_usd: 0, by_issue: {} }, events: [] });

function setUp(answers: Array<() => Promise<string>>) {
  const problems: string[] = [];
  const clock = { now: 0 };
  let calls = 0;
  const reader = createFeedReader({
    load: () => (answers[Math.min(calls++, answers.length - 1)] as () => Promise<string>)(),
    report: (problem) => problems.push(problem),
    now: () => clock.now,
  });
  return { reader, problems, clock, calls: () => calls };
}

describe("the feed reader", () => {
  it("answers at once with what it has, and asks again only when that has aged", async () => {
    const t = setUp([async () => answer(1), async () => answer(2)]);
    expect(t.reader.latest()).toBeNull();
    await new Promise((r) => setTimeout(r));
    expect(t.reader.latest()?.costs.total_usd).toBe(1);
    expect(t.calls()).toBe(1);
    t.clock.now = 60_000;
    expect(t.reader.latest()?.costs.total_usd).toBe(1);
    await new Promise((r) => setTimeout(r));
    expect(t.reader.latest()?.costs.total_usd).toBe(2);
  });

  it("a refresh does not settle for an answer that was asked for earlier", async () => {
    let finish = (_: string) => {};
    const early = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const t = setUp([() => early, async () => answer(2)]);
    t.reader.latest();
    const refreshed = t.reader.refresh();
    finish(answer(1));
    await refreshed;
    expect(t.reader.latest()?.costs.total_usd).toBe(2);
  });

  it("keeps the last good answer and says once what went wrong", async () => {
    const broken = async () => "{}";
    const t = setUp([async () => answer(1), broken, broken]);
    await t.reader.refresh();
    await t.reader.refresh();
    await t.reader.refresh();
    expect(t.reader.latest()?.costs.total_usd).toBe(1);
    expect(t.problems).toEqual(["the answer is not a feed"]);
  });
});
