import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv, type TestEnv } from "../testing/test-env";

const CLI = join(import.meta.dir, "..", "cli.ts");
const NOT_FOUND = /not found|does not exist|no such file/i;
const TIMEOUT = 60_000;

let env: TestEnv;
let repo: string;
let path: string;

function run(argv: string[]) {
  const done = Bun.spawnSync(argv, {
    cwd: repo,
    env: { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir, PATH: path },
  });
  return { code: done.exitCode, text: `${done.stdout}${done.stderr}` };
}
const daemon = (...args: string[]) => run([process.execPath, CLI, "daemon", ...args]);
const start = (...args: string[]) => daemon("start", ...args, "--once", "--no-github");

beforeEach(() => {
  env = createTestEnv();
  repo = join(env.root, "repo");
  const bin = join(env.root, "bin");
  mkdirSync(repo);
  mkdirSync(bin);
  // The preflight only needs these to exist; nothing real is called.
  for (const tool of ["gh", "claude", "jq"]) {
    writeFileSync(join(bin, tool), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, tool), 0o755);
  }
  path = `${bin}:/usr/bin:/bin`;
  run(["git", "init", "-q", "-b", "main"]);
  const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
  run(["git", ...who, "commit", "-q", "--allow-empty", "-m", "init"]);
});
afterEach(() => env.cleanup());

/** The start is refused, names the path, and the daemon journal stays empty. */
function expectRefused(args: string[], missing: string) {
  const out = start(...args);
  expect(out.code).not.toBe(0);
  expect(out.text).toMatch(/config/i);
  expect(out.text).toMatch(NOT_FOUND);
  expect(out.text).toContain(missing);
  expect(daemon("logs").text).not.toContain("daemon.started");
  expect(existsSync(join(env.stateDir, "daemon.pid"))).toBe(false);
}

test.each([
  ["an absolute path", ["--config", "/nofile"], "/nofile"],
  ["a relative path, = form", ["--config=missing/other.json"], "missing/other.json"],
])(
  "AC-1: a missing --config (%s) stops the start",
  (_name, args, missing) => {
    expectRefused(args, missing);
  },
  TIMEOUT,
);

function writeDefaultConfig() {
  mkdirSync(join(repo, ".claude"));
  writeFileSync(join(repo, ".claude", "daemon-config.json"), "{}\n");
}

test(
  "AC-1: a default config file does not stand in for a missing --config",
  () => {
    writeDefaultConfig();
    expectRefused(["--config", "elsewhere.json"], "elsewhere.json");
  },
  TIMEOUT,
);

test.each([
  ["no config file", false],
  ["the default config file", true],
])(
  "AC-2: without --config and with %s the daemon starts as before",
  (_name, withFile) => {
    if (withFile) writeDefaultConfig();
    expectRefused(["--config", "/nofile"], "/nofile");
    const out = start();
    expect(out.text).not.toMatch(/config.*not found/i);
    expect(out.code).toBe(0);
    expect(daemon("logs").text).toContain("daemon.started");
  },
  TIMEOUT,
);
