import { expect, test } from "bun:test";
import { type PoolDemand, poolShare } from "./fleet-pool";

const of = (repo: string, queued: number, active = 0): PoolDemand => ({ repo, queued, active });
const sharesOf = (total: number, ...demand: readonly PoolDemand[]) =>
  demand.map(({ repo }) => poolShare(total, demand, repo));

test("a repository with more issues gets more workers, and each gets one", () => {
  expect(sharesOf(12, of("api", 9), of("web", 3))).toEqual([9, 3]);
  expect(sharesOf(6, of("api", 50), of("web", 0), of("docs", 0))).toEqual([4, 1, 1]);
  expect(sharesOf(2, of("api", 5), of("web", 5), of("docs", 5))).toEqual([1, 1, 1]);
});

test("workers that nobody needs now are spread evenly, for what comes next", () => {
  expect(sharesOf(12, of("api", 0), of("web", 0), of("docs", 0))).toEqual([4, 4, 4]);
  expect(sharesOf(7, of("api", 2), of("web", 0))).toEqual([4, 3]);
});

test("the shares never add up to more than there are workers", () => {
  for (let total = 3; total < 40; total += 1) {
    const all = sharesOf(total, of("api", total * 2), of("web", 7), of("docs", 1));
    expect(all.reduce((sum, share) => sum + share, 0)).toBe(total);
  }
});

test("jobs of another repository that still run keep their place", () => {
  const demand = [of("api", 20), of("web", 0, 5)];
  expect(poolShare(6, demand, "api")).toBe(1);
  expect(poolShare(8, demand, "api")).toBe(3);
});

test("a repository that the fleet does not know gets one worker", () => {
  expect(poolShare(12, [of("api", 3)], "web")).toBe(1);
});
