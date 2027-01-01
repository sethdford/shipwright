import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { main } from "./main";
import { fakeSafetyPorts } from "./testing/fake-safety-ports";
import { createTestEnv } from "./testing/test-env";

test("route decide accepts a template found only in SHIPWRIGHT_TEMPLATES_DIR", async () => {
  const env = createTestEnv();
  try {
    const dir = join(env.home, "team-templates");
    mkdirSync(dir, { recursive: true });
    const builtin = join(import.meta.dir, "../templates/pipelines/fast.json");
    copyFileSync(builtin, join(dir, "team-env.json"));
    const vars = {
      HOME: env.home,
      SHIPWRIGHT_STATE_DIR: env.stateDir,
      SHIPWRIGHT_TEMPLATES_DIR: dir,
    };
    const run = async (...args: string[]) => {
      const out: string[] = [];
      const io = { out: (t: string) => out.push(t), err: () => {} };
      const argv = ["route", ...args, "--json"];
      const code = await main(argv, io, undefined, fakeSafetyPorts, vars);
      return { code, json: () => JSON.parse(out.join("\n")) };
    };

    const decided = await run("decide", "--goal", "x", "--template", "team-env");

    expect(decided.code).toBe(0);
    expect(decided.json().applied.template).toBe("team-env");
    expect((await run("stats")).json().open).toBe(1);
  } finally {
    env.cleanup();
  }
});
