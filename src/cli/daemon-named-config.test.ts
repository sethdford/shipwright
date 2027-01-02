import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../testing/test-env";

const CLI = join(import.meta.dir, "..", "cli.ts");

test.each(["relative", "absolute"])(
  "daemon start reads an existing --config (%s path) and starts",
  (kind) => {
    const env = createTestEnv();
    try {
      const bin = join(env.root, "bin");
      mkdirSync(bin);
      // The preflight only needs these to exist; nothing real is called.
      for (const tool of ["gh", "claude", "jq"]) {
        writeFileSync(join(bin, tool), "#!/bin/sh\nexit 0\n");
        chmodSync(join(bin, tool), 0o755);
      }
      const sh = (...argv: string[]) => {
        const done = Bun.spawnSync(argv, {
          cwd: env.root,
          env: { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir, PATH: `${bin}:/usr/bin:/bin` },
        });
        return { code: done.exitCode, text: `${done.stdout}${done.stderr}` };
      };
      sh("git", "init", "-q", "-b", "main");
      writeFileSync(join(env.root, "my.json"), "{}\n");
      const config = kind === "absolute" ? join(env.root, "my.json") : "my.json";
      const daemon = (...args: string[]) => sh(process.execPath, CLI, "daemon", ...args);
      const out = daemon("start", "--config", config, "--once", "--no-github");
      expect(out.text).not.toMatch(/config.*not found/i);
      expect(out.code).toBe(0);
      expect(daemon("logs").text).toContain("daemon.started");
    } finally {
      env.cleanup();
    }
  },
  60_000,
);
