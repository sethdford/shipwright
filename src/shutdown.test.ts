import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  describeWait,
  exitWhenDone,
  installShutdown,
  lastLineOf,
  reportWhileRunning,
  ShutdownRegistry,
} from "./shutdown";
import { createTestEnv } from "./testing/test-env";

function fakes() {
  const signals: string[] = [];
  const handlers = new Map<string, () => void>();
  const exits: number[] = [];
  const proc = {
    on: (sig: string, fn: () => void) => void handlers.set(sig, fn),
    exit: (code: number) => void exits.push(code),
  };
  return { runner: { killAll: (s: string) => signals.push(s) }, proc, signals, handlers, exits };
}

test("SIGTERM kills children, waits the grace, then SIGKILLs and exits 143", async () => {
  const f = fakes();
  installShutdown(f.runner, f.proc, 10);
  f.handlers.get("SIGTERM")?.();
  expect(f.signals).toEqual(["SIGTERM"]);
  expect(f.exits).toEqual([]);
  await Bun.sleep(40);
  expect(f.signals).toEqual(["SIGTERM", "SIGKILL"]);
  expect(f.exits).toEqual([143]);
});

test("a finished command that is still alive after the grace kills its children and exits (#4566)", async () => {
  const f = fakes();
  exitWhenDone(f.runner, f.proc, 1, 10);
  expect(f.exits).toEqual([]);
  await Bun.sleep(1100);
  expect(f.signals).toEqual(["SIGTERM", "SIGKILL"]);
  expect(f.exits).toEqual([1]);
});

test("a signal first says what the command was waiting on", () => {
  const f = fakes();
  const said: string[] = [];
  installShutdown(f.runner, f.proc, 10, () => said.push(`said before ${f.signals.length} kills`));
  f.handlers.get("SIGTERM")?.();
  expect(said).toEqual(["said before 0 kills"]);
});

test("a long run says every interval what it waits on, and stops when asked (#4121)", async () => {
  const lines: string[] = [];
  let running = ["pid 7, 12 min: bash acceptance-exec.sh prepare --root"];
  const stop = reportWhileRunning(
    () => describeWait(running),
    (l) => lines.push(l),
    20,
  );
  await Bun.sleep(30);
  running = [];
  await Bun.sleep(25);
  stop();
  const count = lines.length;
  await Bun.sleep(30);
  expect(lines.length).toBe(count);
  expect(lines[0]).toContain(
    "still running after 0 min; waiting on 1 child process(es) or agent call(s):",
  );
  expect(lines[0]).toContain("    pid 7, 12 min: bash acceptance-exec.sh prepare --root");
  expect(lines[1]).toContain("no child process or agent call is running");
});

test("the wait report lists the last children to finish under the running ones", () => {
  const text = describeWait(
    [],
    ["pid 3, exit 0, ended 12:11:30Z after 120s: bash acceptance-exec.sh"],
  );
  expect(text).toBe(
    "no child process or agent call is running (waiting inside shipwright itself)\n" +
      "  last to finish:\n    pid 3, exit 0, ended 12:11:30Z after 120s: bash acceptance-exec.sh",
  );
});

test("SIGINT exits 130, and a second signal does not repeat the shutdown", async () => {
  const f = fakes();
  installShutdown(f.runner, f.proc, 10);
  f.handlers.get("SIGINT")?.();
  f.handlers.get("SIGINT")?.();
  await Bun.sleep(40);
  expect(f.signals).toEqual(["SIGTERM", "SIGKILL"]);
  expect(f.exits).toEqual([130]);
});

test("ShutdownRegistry fans one shutdown signal out to every registered runner", async () => {
  const f = fakes();
  const seen: string[] = [];
  const registry = new ShutdownRegistry();
  registry.register({ killAll: (s) => seen.push(`a:${s}`) });
  registry.register({ killAll: (s) => seen.push(`b:${s}`) });
  installShutdown(registry, f.proc, 10);
  f.handlers.get("SIGTERM")?.();
  await Bun.sleep(40);
  expect(seen).toEqual(["a:SIGTERM", "b:SIGTERM", "a:SIGKILL", "b:SIGKILL"]);
  expect(f.exits).toEqual([143]);
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("killing `shipwright tournament` with SIGTERM leaves no child processes (#8791)", async () => {
  const env = createTestEnv();
  try {
    const repo = join(env.root, "repo");
    mkdirSync(repo, { recursive: true });
    const gitEnv = {
      PATH: "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin",
      HOME: env.home,
      SHIPWRIGHT_STATE_DIR: env.stateDir,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: repo, env: gitEnv });
    expect(git("init", "-q", "-b", "main").exitCode).toBe(0);
    expect(git("config", "user.email", "t@t.invalid").exitCode).toBe(0);
    expect(git("config", "user.name", "t").exitCode).toBe(0);
    writeFileSync(join(repo, "f.txt"), "hello\n");
    expect(git("add", ".").exitCode).toBe(0);
    expect(git("commit", "-q", "-m", "init").exitCode).toBe(0);

    const goalFile = join(env.root, "goal.md");
    const pidFile = join(env.root, "child.pid");
    writeFileSync(goalFile, "Fix bug\n");
    const cli = join(import.meta.dir, "cli.ts");
    const proc = Bun.spawn(
      [
        process.execPath,
        cli,
        "tournament",
        "--goal-file",
        goalFile,
        "--test-cmd",
        "true",
        "--setup-cmd",
        `sleep 30 & echo $! > "${pidFile}"; wait`,
        "--attempts",
        "1",
      ],
      { cwd: repo, env: gitEnv, stdout: "pipe", stderr: "pipe" },
    );

    const deadline = Date.now() + 15_000;
    // The shell creates the file before it writes the pid, so wait for the whole line.
    const written = () => (existsSync(pidFile) ? readFileSync(pidFile, "utf8") : "");
    while (!written().endsWith("\n") && Date.now() < deadline) await Bun.sleep(50);
    const childPid = Number(written().trim());
    expect(Number.isInteger(childPid) && childPid > 0).toBe(true);
    expect(isAlive(childPid)).toBe(true);

    proc.kill("SIGTERM");
    const exitCode = await proc.exited;
    expect(exitCode).toBe(143);
    await Bun.sleep(100);
    expect(isAlive(childPid)).toBe(false);
  } finally {
    env.cleanup();
  }
}, 20_000);

test("lastLineOf keeps the last non-empty stdout line across chunks (#9225)", () => {
  expect(lastLineOf("a\nSteward PR #1: wait\n\n")).toBe("Steward PR #1: wait");
  expect(lastLineOf(new TextEncoder().encode("x\ny\n"), "old")).toBe("y");
  expect(lastLineOf("\n  \n", "old")).toBe("old");
  expect(lastLineOf(42, "old")).toBe("old");
});
