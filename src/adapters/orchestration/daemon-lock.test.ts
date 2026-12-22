import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { DaemonLock } from "./daemon-lock";

function withLock(run: (lock: DaemonLock, file: string) => Promise<void>) {
  return async () => {
    const env = createTestEnv();
    try {
      mkdirSync(env.stateDir, { recursive: true });
      const lock = new DaemonLock(new BunProcessRunner(), env.stateDir);
      await run(lock, join(env.stateDir, "daemon.lock"));
    } finally {
      env.cleanup();
    }
  };
}

test(
  "one holder at a time, and released for the next",
  withLock(async (lock, file) => {
    const release = await lock.acquire();
    expect(release).not.toBeNull();
    expect(await lock.isStale()).toBe(false);
    expect(await lock.acquire()).toBeNull();
    release?.();
    expect(existsSync(file)).toBe(false);
    expect(await lock.acquire()).not.toBeNull();
  }),
);

test(
  "takes over the lock of a daemon that was killed",
  withLock(async (lock, file) => {
    const dead = Bun.spawn(["true"]);
    await dead.exited;
    writeFileSync(file, `${dead.pid}\n`);
    expect(await lock.isStale()).toBe(true);
    expect(await lock.acquire()).not.toBeNull();
    expect(readFileSync(file, "utf8")).toStartWith(`${process.pid}\n`);
  }),
);

test(
  "a process that got the dead daemon's id does not hold its lock",
  withLock(async (lock, file) => {
    writeFileSync(file, `${process.pid}\nMon Jan  1 00:00:00 2001\n`);
    expect(await lock.isStale()).toBe(true);
    expect(await lock.acquire()).not.toBeNull();
  }),
);

test(
  "an empty lock file, as an older version could leave, does not block",
  withLock(async (lock, file) => {
    writeFileSync(file, "");
    expect(await lock.acquire()).not.toBeNull();
  }),
);
