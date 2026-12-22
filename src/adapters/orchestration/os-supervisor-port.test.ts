import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { buildSupervisorPort } from "./os-supervisor-port";

let world: AdapterWorld;
const port = (env: Record<string, string> = {}) =>
  buildSupervisorPort(
    { HOME: world.env.home, ...env },
    world.durability,
    world.runner,
    world.path("checkout"),
  );

beforeEach(() => {
  world = adapterWorld();
});
afterEach(() => world.env.cleanup());

test("finds the launcher next to the scripts, then on the path, then in the checkout", async () => {
  expect(await port().resolveSwBinary()).toBeNull();
  const own = world.file("checkout/scripts/sw", "", 0o755);
  expect(await port().resolveSwBinary()).toBe(realpathSync(own));
  const installed = world.file("bin/sw", "", 0o755);
  const PATH = `:${world.path("bin")}`;
  expect(await port({ PATH }).resolveSwBinary()).toBe(realpathSync(installed));
  const SCRIPT_DIR = world.path("checkout/scripts");
  expect(await port({ PATH, SCRIPT_DIR }).resolveSwBinary()).toBe(realpathSync(own));
  const elsewhere = { SCRIPT_DIR: world.path("none") };
  expect(await port({ PATH, ...elsewhere }).resolveSwBinary()).toBe(realpathSync(installed));
  expect(await port(elsewhere).resolveSwBinary()).toBeNull();
});

test("a service file is readable by all and can be removed", () => {
  const supervisor = port();
  const file = `${supervisor.paths().systemdUserDir}/shipwright.service`;
  supervisor.ensureDir(supervisor.paths().logDir);
  supervisor.writeServiceFile(file, "[Unit]\n");
  expect(readFileSync(file, "utf8")).toBe("[Unit]\n");
  expect(statSync(file).mode & 0o777).toBe(0o644);
  supervisor.removeFile(file);
  expect(supervisor.fileExists(file)).toBe(false);
  expect(existsSync(supervisor.paths().logDir)).toBe(true);
});

test("asks launchctl on a Mac, and says when it refused", async () => {
  const mac = port({ OSTYPE: "darwin24" });
  expect(mac.detectOs()).toEqual({ os: "macos", rawOs: "darwin24" });
  world.state.answer = ({ argv }) =>
    argv[1] === "list" ? { stdout: "1 0 com.shipwright.daemon" } : {};
  expect(await mac.launchctlLoad("/a.plist")).toBe(true);
  expect(await mac.launchctlUnload("/a.plist")).toBe(true);
  expect(await mac.launchctlList()).toContain("com.shipwright.daemon");
  world.state.answer = () => ({ exitCode: 5, stdout: "half an answer" });
  expect(await mac.launchctlLoad("/a.plist")).toBe(false);
  expect(await mac.launchctlUnload("/a.plist")).toBe(false);
  expect(await mac.launchctlList()).toBe("");
  expect(world.typed().slice(0, 2)).toEqual([
    "launchctl load /a.plist",
    "launchctl unload /a.plist",
  ]);
});

test("asks systemd on Linux and reads the newest lines of its journal", async () => {
  const linux = port({ PATH: world.path("bin") });
  expect(await linux.hasJournalctl()).toBe(false);
  world.file("bin/journalctl", "", 0o755);
  expect(await linux.hasJournalctl()).toBe(true);
  expect(await linux.systemctlUser(["enable", "x.service"])).toBe(true);
  expect(world.typed()).toEqual(["systemctl --user enable x.service"]);
  world.state.answer = () => ({ stdout: "one\ntwo\nthree\n" });
  expect(await linux.recentJournalLines("x", 2)).toEqual(["two", "three"]);
  world.state.answer = () => ({ exitCode: 1, stdout: "no" });
  expect(await linux.recentJournalLines("x", 2)).toEqual([]);
  expect(await linux.systemctlUser(["stop", "x"])).toBe(false);
  expect(await linux.tailJournal("x")).toBe(1);
});

test("reads the end of a log and finds bun", async () => {
  const log = world.file("a.log", "1\n2\n3\n");
  expect(port().tailFileLines(log, 2)).toEqual(["2", "3"]);
  expect(port().tailFileLines(world.file("empty.log", ""), 2)).toEqual([]);
  expect(port().tailFileLines("/none", 2)).toEqual([]);
  expect(await port().resolveBunBinary()).toBe("bun");
  const bun = world.file("bin/bun", "", 0o755);
  expect(await port({ PATH: world.path("bin") }).resolveBunBinary()).toBe(bun);
});

test("records what it did in the journal", async () => {
  await port().recordEvent("launchd.installed", { service: "daemon" });
  const entries = await world.durability.journal.read("launchd-events");
  expect(entries.ok && entries.value.map((e) => e.data)).toEqual([{ service: "daemon" }]);
});
