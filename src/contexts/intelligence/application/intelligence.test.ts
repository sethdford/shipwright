import { expect, test } from "bun:test";
import type { AdapterError, WorkspaceStore } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { RoutingRecord } from "../domain/records";
import { run } from "../domain/test-fixtures";
import { runIntelligence } from "./intelligence";

async function predictCost(read: Result<readonly RoutingRecord[], AdapterError>) {
  const out: string[] = [];
  const io = { out: (l: string) => out.push(l), err: (l: string) => out.push(l) };
  const log = { read: async () => read, append: async () => ok(undefined) };
  const ws = {} as WorkspaceStore;
  const code = await runIntelligence(["predict-cost", "fix: login"], ws, io, () => ({
    log,
    now: () => 0,
  }));
  return { code, out: out.join("\n") };
}

test("the cost of an issue is what finished runs of its size cost, and nothing without them", async () => {
  const runs = [
    run("bug", "small", "success", { costUsd: 1 }),
    run("bug", "small", "failure", { costUsd: 2 }),
    run("bug", "small", "success"),
    run("feature", "large", "success", { costUsd: 30 }),
  ];
  const some = await predictCost(ok(runs.flatMap((r) => [r.decision, r.outcome])));
  expect(JSON.parse(some.out)).toMatchObject({ estimated_cost_usd: 1.5, based_on_runs: 2 });
  const none = await predictCost(ok([]));
  expect(JSON.parse(none.out)).toMatchObject({ estimated_cost_usd: null, based_on_runs: 0 });
});

test("an unreadable routing log is an error, not a guess", async () => {
  const broken = await predictCost(err({ kind: "failed", message: "disk" }));
  expect(broken).toEqual({ code: 1, out: "Cannot read the routing log: disk" });
});
