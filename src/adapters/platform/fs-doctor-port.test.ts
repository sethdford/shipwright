import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { FsDoctorPort } from "./fs-doctor-port";

let world: AdapterWorld;
let port: FsDoctorPort;

beforeEach(() => {
  world = adapterWorld();
  const PATH = `:${world.path("bin")}:/usr/bin:/bin`;
  const env = { HOME: world.env.home, PATH, GH_TOKEN: "secret", UNSET: undefined };
  port = new FsDoctorPort(env, world.durability);
});
afterEach(() => world.env.cleanup());

test("runs a program from the path, and says when there is none", async () => {
  world.file("bin/tool", '#!/bin/sh\necho "$1 $GH_TOKEN"; echo bad >&2; exit 3\n', 0o755);
  world.file("bin/plain", "", 0o644);
  expect(await port.runCommand("tool", ["a"])).toEqual({
    ok: false,
    stdout: "a secret\n",
    stderr: "bad\n",
  });
  expect(port.commandExists("plain")).toBe(false);
  expect(await port.runCommand("plain", [])).toMatchObject({
    ok: false,
    stderr: "plain: not found",
  });
});

test("Claude is started without the GitHub token", async () => {
  world.file("bin/claude", '#!/bin/sh\necho "token=$GH_TOKEN"\n', 0o755);
  expect((await port.runCommand("claude", ["--version"])).stdout).toBe("token=\n");
});

test("repairs files: copies, makes executable, writes as a whole and adds lines", () => {
  const script = world.file("a.sh", "#!/bin/sh\n");
  const copy = world.path("new/folder/a.sh");
  expect(port.isExecutable(script)).toBe(false);
  expect(port.copyFile(script, copy)).toBe(true);
  expect(port.chmodExec(copy)).toBe(true);
  expect(port.isExecutable(copy)).toBe(true);
  expect(port.fileModeOctal(copy)).toBe("755");
  const settings = world.path("other/settings.txt");
  expect(port.writeTextAtomic(settings, "one\n")).toBe(true);
  expect(port.appendText(settings, "two\n")).toBe(true);
  expect(port.readTextFile(settings)).toBe("one\ntwo\n");
  expect(port.fileSizeBytes(settings)).toBe(8);
  expect(port.mkdirp(world.path("x/y"))).toBe(true);
  expect(port.dirExists(world.path("x/y"))).toBe(true);
  expect(port.isWritable(world.path("x/y"))).toBe(true);
  expect(port.listSubdirs(world.path("x"))).toEqual(["y"]);
  expect(port.listDirFiles(world.path("other"), ".txt")).toEqual(["settings.txt"]);
  expect(port.resolveRealDir(script)).toBe(port.resolveRealDir(world.path("other")));
});

test("what cannot be read or written is told, not thrown", () => {
  const none = world.path("none/file");
  const below = `${world.file("file", "")}/below`;
  expect(port.fileExists(none)).toBe(false);
  expect(port.dirExists(none)).toBe(false);
  expect(port.isExecutable(world.env.home)).toBe(false);
  expect(port.isWritable(none)).toBe(false);
  expect(port.readTextFile(none)).toBeNull();
  expect(port.fileModeOctal(none)).toBeNull();
  expect(port.fileSizeBytes(none)).toBeNull();
  expect(port.listDirFiles(none)).toEqual([]);
  expect(port.listSubdirs(none)).toEqual([]);
  expect(port.resolveRealDir(none)).toBe(world.path("none"));
  expect(port.chmodExec(none)).toBe(false);
  expect(port.appendText(none, "x")).toBe(false);
  expect(port.copyFile(none, world.path("b"))).toBe(false);
  expect(port.mkdirp(below)).toBe(false);
  expect(port.writeTextAtomic(below, "x")).toBe(false);
});

test("knows this checkout, the time and which programs still run", async () => {
  expect(existsSync(`${port.repoRoot()}/package.json`)).toBe(true);
  expect(port.scriptsDir()).toBe(`${port.repoRoot()}/scripts`);
  expect(port.nowLocal()).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  expect(port.nowEpoch()).toBeGreaterThan(1_700_000_000);
  expect(port.env("GH_TOKEN")).toBe("secret");
  expect(port.platform()).toBe(process.platform);
  expect(port.pidAlive(process.pid)).toBe(true);
  const gone = Bun.spawn(["true"]);
  await gone.exited;
  expect(port.pidAlive(gone.pid)).toBe(false);
});

test("an event goes to the file and, when there is one, to the journal", async () => {
  await port.emitEventLine("doctor.done", { ok: "1" }, '{"type":"doctor.done"}');
  await new FsDoctorPort({ HOME: world.env.home }).emitEventLine("doctor.done", {}, "second");
  const file = `${world.env.stateDir}/events.jsonl`;
  expect(readFileSync(file, "utf8")).toBe('{"type":"doctor.done"}\nsecond\n');
  expect(statSync(file).isFile()).toBe(true);
  const entries = await world.durability.journal.read("doctor-events");
  expect(entries.ok && entries.value.map((e) => e.data)).toEqual([{ ok: "1" }]);
});
