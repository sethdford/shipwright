import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createTestEnv, type TestEnv } from "../../src/testing/test-env";

const INSTALLER = readFileSync(resolve(import.meta.dir, "../../scripts/install-remote.sh"), "utf8");
const TARBALLS = ["darwin-arm64", "darwin-x86_64", "linux-x86_64"].map(
  (platform) => `shipwright-${platform}.tar.gz`,
);

let env: TestEnv;
beforeEach(() => {
  env = createTestEnv();
});
afterEach(() => env.cleanup());

const at = (...path: string[]) => join(env.root, ...path);
const lib = (...path: string[]) => join(env.home, ".local/lib/shipwright", ...path);

function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/** Publishes a small release whose `sw` prints its version and answers other commands with `exit`. */
function publish(version: string, given: { exit?: number; extra?: string } = {}) {
  const stage = at(`stage-${version}`);
  put(join(stage, "package.json"), `{\n  "name": "x",\n  "version": "${version}"\n}\n`);
  const answer = `[[ "$1" == version ]] && { echo "shipwright v${version} — x"; exit 0; }`;
  put(join(stage, "scripts/sw"), `#!/usr/bin/env bash\n${answer}\nexit ${given.exit ?? 0}\n`);
  put(join(stage, "scripts/install-completions.sh"), "exit 0\n");
  if (given.extra) put(join(stage, given.extra), "");
  mkdirSync(at("release"), { recursive: true });
  const sums = TARBALLS.map((name) => {
    const made = Bun.spawnSync(["tar", "-czf", at("release", name), "-C", stage, "."]);
    expect(made.exitCode).toBe(0);
    const hash = new Bun.CryptoHasher("sha256").update(readFileSync(at("release", name)));
    return `${hash.digest("hex")}  ${name}`;
  });
  writeFileSync(at("release/checksums.txt"), `${sums.join("\n")}\n`);
}

/** Runs the installer the documented way: piped into bash, with nothing of the repository beside it. */
function install(path = `${dirname(process.execPath)}:/usr/bin:/bin`, script = INSTALLER) {
  const done = Bun.spawnSync(["bash"], {
    cwd: env.root,
    env: { HOME: env.home, PATH: path, SHIPWRIGHT_DOWNLOAD_URL: `file://${at("release")}` },
    stdin: new TextEncoder().encode(script),
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: done.exitCode, text: `${done.stdout}${done.stderr}` };
}

test("piped into bash, it installs the release and links the commands", () => {
  publish("1.2.3", { extra: "dist/cli.js" });
  const { code, text } = install();
  expect(text).toContain("v1.2.3");
  expect(code).toBe(0);
  expect(existsSync(lib("dist/cli.js"))).toBe(true);
  const run = Bun.spawnSync([join(env.home, ".local/bin/shipwright"), "version"]);
  expect(run.stdout.toString()).toContain("v1.2.3");
});

test("an update leaves nothing of the old version behind", () => {
  publish("1.2.3", { extra: "old.txt" });
  expect(install().code).toBe(0);
  publish("1.3.0");
  expect(install().code).toBe(0);
  expect(readFileSync(lib("package.json"), "utf8")).toContain("1.3.0");
  expect(existsSync(lib("old.txt"))).toBe(false);
});

test("a wrong checksum or a release that does not run keeps the working version", () => {
  publish("1.2.3");
  expect(install().code).toBe(0);
  publish("1.3.0", { exit: 1 });
  const broken = install();
  expect(broken.code).toBe(1);
  expect(broken.text).toContain("does not run");
  publish("1.4.0");
  writeFileSync(at("release/checksums.txt"), "0000  other.tar.gz\n");
  const tampered = install();
  expect(tampered.code).toBe(1);
  expect(tampered.text).toContain("checksum");
  expect(readFileSync(lib("package.json"), "utf8")).toContain("1.2.3");
});

test("it never replaces a directory that is not Shipwright", () => {
  publish("1.2.3");
  put(lib("notes.txt"), "mine");
  expect(install().code).toBe(1);
  expect(readFileSync(lib("notes.txt"), "utf8")).toBe("mine");
});

test("without Bun it says what to do and installs nothing", () => {
  publish("1.2.3");
  const { code, text } = install("/usr/bin:/bin");
  expect(code).toBe(1);
  expect(text).toContain("https://bun.sh");
  expect(existsSync(lib())).toBe(false);
});

test("a download of the script that stops halfway runs nothing", () => {
  publish("1.2.3");
  const { text } = install(undefined, INSTALLER.slice(0, INSTALLER.lastIndexOf("main ")));
  expect(text).toBe("");
  expect(existsSync(lib())).toBe(false);
});
