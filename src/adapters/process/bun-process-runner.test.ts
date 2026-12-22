import { expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import { createTestEnv } from "../../testing/test-env";
import { allProcessRunners, BunProcessRunner, isTransientSpawnEbadf } from "./bun-process-runner";

const runner = new BunProcessRunner();
const fast = new BunProcessRunner({ killGraceMs: 300, drainMs: 300 });

/** True while `pid` runs. A zombie counts as dead: where PID 1 never reaps orphans (some containers), a killed
 *  process stays a zombie, `kill(pid, 0)` still succeeds, and the check would report a kill that worked as a failure. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]?.[0] !== "Z";
  } catch {
    return true; // no /proc (macOS): kill(pid, 0) succeeded, so it runs
  }
}

async function timed<T>(p: Promise<T>): Promise<{ value: T; ms: number }> {
  const t = Date.now();
  const value = await p;
  return { value, ms: Date.now() - t };
}

test("streams each chunk to onOutput while the child runs, and still returns all output", async () => {
  const seen: string[] = [];
  let seenBeforeExit = 0;
  const r = await runner.run({
    argv: ["sh", "-c", "echo first; sleep 0.3; echo second >&2"],
    onOutput: (c) => {
      seen.push(c);
      if (c.includes("first")) seenBeforeExit = seen.length;
    },
  });
  expect(seenBeforeExit).toBe(1);
  expect(seen.join("")).toContain("second");
  expect(r.stdout).toBe("first\n");
  expect(r.stderr).toBe("second\n");
});

test("captures stdout, stderr and exit code", async () => {
  const r = await runner.run({ argv: ["sh", "-c", "echo out; echo err >&2; exit 3"] });
  expect(r).toEqual({ exitCode: 3, stdout: "out\n", stderr: "err\n", timedOut: false });
});

test("passes argv literally — no shell expansion of arguments", async () => {
  const r = await runner.run({ argv: ["echo", "$(whoami)", "`id`"] });
  expect(r.stdout).toBe("$(whoami) `id`\n");
});

test("feeds stdin", async () => {
  const r = await runner.run({ argv: ["cat"], stdin: "hello" });
  expect(r.stdout).toBe("hello");
});

test("kills the process on timeout", async () => {
  const r = await runner.run({ argv: ["sleep", "5"], timeoutMs: 100 });
  expect(r.timedOut).toBe(true);
  expect(r.exitCode).not.toBe(0);
});

test("child ignoring SIGTERM is killed after the grace period", async () => {
  const { value: r, ms } = await timed(
    fast.run({ argv: ["sh", "-c", "trap '' TERM; sleep 3"], timeoutMs: 200 }),
  );
  expect(ms).toBeLessThan(1500);
  expect(r.timedOut).toBe(true);
  expect(r.exitCode).not.toBe(0);
});

test("grandchild holding the pipe cannot outlive the timeout", async () => {
  const { value: r, ms } = await timed(
    fast.run({ argv: ["sh", "-c", "sleep 3 & wait"], timeoutMs: 200 }),
  );
  expect(ms).toBeLessThan(1500);
  expect(r.timedOut).toBe(true);
});

test("background grandchild cannot hold run() hostage without a timeout", async () => {
  const { value: r, ms } = await timed(fast.run({ argv: ["sh", "-c", "(sleep 3 &); echo done"] }));
  expect(ms).toBeLessThan(1500);
  expect(r.stdout).toBe("done\n");
  expect(r.timedOut).toBe(false);
});

test("env replaces the child environment when given", async () => {
  const r = await runner.run({
    argv: ["sh", "-c", "echo $FOO"],
    env: { PATH: "/usr/bin:/bin", FOO: "bar" },
  });
  expect(r.stdout).toBe("bar\n");
});

test("cwd is honoured", async () => {
  const env = createTestEnv();
  try {
    const r = await runner.run({ argv: ["pwd"], cwd: env.root });
    expect(realpathSync(r.stdout.trim())).toBe(realpathSync(env.root));
  } finally {
    env.cleanup();
  }
});

test("rejects when the program cannot be started", async () => {
  await expect(runner.run({ argv: ["definitely-not-a-real-binary-xyz"] })).rejects.toThrow();
});

test("killAll terminates an in-flight run", async () => {
  const pending = timed(fast.run({ argv: ["sleep", "5"] }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  fast.killAll("SIGKILL");
  const { value: r, ms } = await pending;
  expect(ms).toBeLessThan(1500);
  expect(r.exitCode).not.toBe(0);
});

test("timed-out run leaves no surviving grandchild that ignores SIGTERM", async () => {
  // Grace must exceed drain, or the SIGKILL timer races run() returning and hides the leak.
  const env = createTestEnv();
  const pidFile = `${env.root}/grandchild.pid`;
  const slowGrace = new BunProcessRunner({ killGraceMs: 2000, drainMs: 300 });
  try {
    const r = await slowGrace.run({
      argv: [
        "sh",
        "-c",
        `sh -c 'trap "" TERM; echo $$ > "$1"; exec sleep 41' _ "$1" & sleep 42; wait`,
        "_",
        pidFile,
      ],
      timeoutMs: 200,
    });
    expect(r.timedOut).toBe(true);
    const pid = Number((await Bun.file(pidFile).text()).trim());
    expect(pid).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(isRunning(pid)).toBe(false);
  } finally {
    try {
      const pid = Number((await Bun.file(pidFile).text()).trim());
      if (Number.isInteger(pid) && pid > 0) process.kill(pid, "SIGKILL");
    } catch {
      // already gone (the expected case) or never started
    }
    env.cleanup();
  }
});

async function withKillSpy<T>(
  impl: (pid: number, signal?: string | number) => unknown,
  body: () => Promise<T>,
): Promise<T> {
  const original = process.kill;
  process.kill = impl as typeof process.kill;
  try {
    return await body();
  } finally {
    process.kill = original;
  }
}

test("killAll does not signal a pid whose run has completed", async () => {
  await runner.run({ argv: ["true"] });
  const calls: number[] = [];
  await withKillSpy(
    (pid) => calls.push(pid),
    async () => runner.killAll("SIGKILL"),
  );
  expect(calls).toEqual([]);
});

test("killAll swallows kill failures and still signals every in-flight run", async () => {
  const a = timed(fast.run({ argv: ["sleep", "5"] }));
  const b = timed(fast.run({ argv: ["sleep", "5"] }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  const calls: number[] = [];
  await withKillSpy(
    (pid) => {
      calls.push(pid);
      throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
    },
    async () => fast.killAll("SIGTERM"),
  );
  expect(calls).toHaveLength(2);
  expect(calls.every((pid) => pid < 0)).toBe(true);
  fast.killAll("SIGKILL");
  await Promise.all([a, b]);
});

test("reapGroup kills a background job left behind by a leader that exited normally", async () => {
  const env = createTestEnv();
  const pidFile = `${env.root}/bg.pid`;
  try {
    const reaping = new BunProcessRunner({ drainMs: 200, reapGroup: true });
    const r = await reaping.run({
      argv: ["sh", "-c", `sleep 43 >/dev/null 2>&1 & echo $! > '${pidFile}'`],
    });
    expect(r.exitCode).toBe(0);
    const pid = Number(await Bun.file(pidFile).text());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(isRunning(pid)).toBe(false);
  } finally {
    try {
      process.kill(Number(await Bun.file(pidFile).text()), "SIGKILL");
    } catch {
      // already gone (the expected case) or never started
    }
    env.cleanup();
  }
});

test("isTransientSpawnEbadf matches Bun SystemError-like objects and ignores other errors", () => {
  expect(isTransientSpawnEbadf({ code: "EBADF", syscall: "epoll_ctl", message: "bad fd" })).toBe(
    true,
  );
  expect(
    isTransientSpawnEbadf(
      Object.assign(new Error("EBADF: bad file descriptor"), { code: "EBADF" }),
    ),
  ).toBe(true);
  expect(isTransientSpawnEbadf(Object.assign(new Error("ENOENT"), { code: "ENOENT" }))).toBe(false);
  expect(isTransientSpawnEbadf(null)).toBe(false);
});

test("falls back to node:child_process when Bun.spawn repeatedly throws transient EBADF", async () => {
  const originalSpawn = Bun.spawn;
  let attempts = 0;
  (Bun as { spawn: typeof Bun.spawn }).spawn = (() => {
    attempts++;
    throw Object.assign(new Error("EBADF: bad file descriptor, epoll_ctl"), {
      code: "EBADF",
      syscall: "epoll_ctl",
    });
  }) as unknown as typeof Bun.spawn;
  try {
    const r = await runner.run({ argv: ["cat"], stdin: "fallback-ok" });
    expect(attempts).toBe(4);
    expect(r).toEqual({ exitCode: 0, stdout: "fallback-ok", stderr: "", timedOut: false });
  } finally {
    (Bun as { spawn: typeof Bun.spawn }).spawn = originalSpawn;
  }
});

test("lists each running child with its age and command, and forgets it once it exits", async () => {
  const runner = new BunProcessRunner();
  const run = runner.run({ argv: ["sleep", "0.5"], timeoutMs: 5_000 });
  await Bun.sleep(100);
  const during = allProcessRunners.describeRunning(Date.now() + 120_000);
  expect(during.some((l) => /^pid \d+, 2 min: sleep 0\.5$/.test(l))).toBe(true);
  await run;
  expect(allProcessRunners.describeRunning().some((l) => l.endsWith("sleep 0.5"))).toBe(false);
  const last = allProcessRunners.describeFinished().at(-1) ?? "";
  expect(last).toMatch(/^pid \d+, exit 0, ended \d\d:\d\d:\d\dZ after [01]s: sleep 0\.5$/);
});
