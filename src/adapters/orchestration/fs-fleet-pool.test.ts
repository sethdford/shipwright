import { afterEach, beforeEach, expect, test } from "bun:test";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { RunHistoryReader } from "../state/run-history-reader";
import { FsFleetPool } from "./fs-fleet-pool";

let world: AdapterWorld;
beforeEach(() => {
  world = adapterWorld();
});
afterEach(() => world.env.cleanup());

const poolOf = (repo: string) => {
  const { home } = world.env;
  return new FsFleetPool(home, repo, new RunHistoryReader(home));
};
const pool = { total_workers: 4, rebalance_interval_seconds: 60 };
const fleet = (worker_pool?: object) => {
  const repos = { api: { repo: "acme/api" }, web: { repo: "acme/web" }, old: {} };
  world.file("home/.shipwright/fleet-state.json", JSON.stringify({ repos, worker_pool }));
};

test("only a repository of a running fleet with a pool shares workers", async () => {
  expect(await poolOf("acme/api").settings()).toBeNull();
  fleet();
  expect(await poolOf("acme/api").settings()).toBeNull();
  fleet(pool);
  expect(await poolOf("acme/api").settings()).toEqual(pool);
  expect(await poolOf("acme/other").settings()).toBeNull();
  expect(await poolOf("").settings()).toBeNull();
});

test("the demand of each repository comes from what its daemon wrote", async () => {
  fleet(pool);
  const event = (type: string, repo: string, issue?: number) =>
    JSON.stringify({ type, repo, issue, ts: "2026-01-01T10:20:30Z" });
  const log = [
    ...[event("daemon.started", "acme/api"), event("daemon.started", "acme/web")],
    ...[event("daemon.spawn", "acme/api", 1), event("daemon.spawn", "acme/api", 2)],
  ];
  world.file("home/.shipwright/events.jsonl", log.join("\n"));
  expect(await poolOf("acme/web").demand()).toEqual([
    { repo: "acme/api", active: 2, queued: 0 },
    { repo: "acme/web", active: 0, queued: 0 },
  ]);
});
