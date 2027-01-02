import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { TmuxFleetPort } from "./tmux-fleet-port";

let world: AdapterWorld;
const port = (env: Record<string, string> = {}) =>
  new TmuxFleetPort(
    world.runner,
    world.durability,
    { HOME: world.env.home, ...env },
    () => world.path("work"),
    "/src/sw",
    0,
  );

beforeEach(() => {
  world = adapterWorld();
});
afterEach(() => world.env.cleanup());

test("starts a daemon in a session of its own and stops it again", async () => {
  await port().tmuxStartDaemonSession("fleet-api", "/repos/api", "/tmp/c.json", "acme/api");
  await port().settle();
  await port().stopDaemonSession("fleet-api", "/repos/api", "acme/api");
  expect(world.typed()).toEqual([
    "tmux new-session -d -s fleet-api -c /repos/api /src/sw/scripts/sw daemon start --config /tmp/c.json --repo acme/api",
    "/src/sw/scripts/sw daemon stop --repo acme/api",
    "tmux kill-session -t =fleet-api",
  ]);
  world.state.answer = () => ({ exitCode: 1 });
  expect(await port().tmuxHasSession("fleet-api")).toBe(false);
  const bin = world.file("bin/shipwright", "", 0o755);
  await port({ PATH: world.path("bin") }).tmuxStartDaemonSession("s", "/r", "/c", "r");
  expect(world.typed().at(-1)).toContain(bin);
});

test("a daemon gets its config file by a path that holds inside the repository", async () => {
  await port().tmuxStartDaemonSession("s", "../api", "../api/.claude/daemon-config.json", "r");
  expect(world.typed().at(-1)).toContain(
    `--config ${world.path("api/.claude/daemon-config.json")}`,
  );
});

test("paths count from the working folder, and unreadable ones are no error", () => {
  const fleet = port();
  fleet.writeTextAtomic("fleet.json", "{}");
  expect(fleet.readTextFile(world.path("work/fleet.json"))).toBe("{}");
  expect(fleet.fileExists("fleet.json")).toBe(true);
  fleet.removeFile("fleet.json");
  expect(fleet.fileExists("fleet.json")).toBe(false);
  expect(fleet.dirExists("none")).toBe(false);
  expect(fleet.readTextFile(".")).toBeNull();
});

test("the repositories next to this one are found, hidden ones are not", () => {
  for (const name of ["b", "a", ".hidden"]) {
    mkdirSync(world.path("repos", name, ".git"), { recursive: true });
  }
  mkdirSync(world.path("repos/plain"));
  expect(port().listSiblingGitRepos(world.path("repos/a"))).toEqual([
    world.path("repos/a"),
    world.path("repos/b"),
  ]);
  expect(port().listSiblingGitRepos(world.path("none/a"))).toEqual([]);
});

test("the daemon is counted from the run history", async () => {
  const none = { active: "-", queued: "-", done: "-", lastPoll: "-" };
  expect(await port().readDaemonSnapshot()).toEqual(none);
  const event = (type: string, more: object = {}) =>
    JSON.stringify({ type, ts: "2026-01-01T10:20:30Z", ...more });
  world.file(
    "home/.shipwright/events.jsonl",
    [
      event("daemon.started"),
      event("daemon.poll"),
      event("daemon.spawn", { issue: 1 }),
      event("daemon.spawn", { issue: 2 }),
      event("daemon.reap", { issue: 1, result: "success" }),
    ].join("\n"),
  );
  expect(await port().readDaemonSnapshot()).toEqual({
    active: "1",
    queued: "0",
    done: "1",
    lastPoll: "10:20:30",
  });
});

test("machines are counted by what their last check said", () => {
  expect(port().readMachineSummary()).toBeNull();
  world.file("home/.shipwright/machines.json", '{"machines":[]}');
  expect(port().readMachineSummary()).toBeNull();
  world.file("home/.shipwright/machines.json", '{"machines":[{},{},{}]}');
  expect(port().readMachineSummary()).toEqual({ registered: 3, online: 0, offline: 0 });
  world.file(
    "home/.shipwright/machine-health.json",
    '{"a":{"status":"online"},"b":{"status":"offline"},"c":{}}',
  );
  expect(port().readMachineSummary()).toEqual({ registered: 3, online: 1, offline: 1 });
  world.file("home/.shipwright/machines.json", "not json");
  expect(port().readMachineSummary()).toBeNull();
});

test("discovery is a script that gets the words as they are", async () => {
  world.state.answer = () => ({ exitCode: 2, stdout: "o", stderr: "e" });
  expect(await port().runDiscover(["--org", "a b"])).toEqual({
    exitCode: 2,
    stdout: "o",
    stderr: "e",
  });
  expect(world.ran[0]?.argv.slice(1)).toEqual([
    "/src/sw/scripts/sw-fleet-discover.sh",
    "--org",
    "a b",
  ]);
});
