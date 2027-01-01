import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { main } from "./main";
import { fakeSafetyPorts } from "./testing/fake-safety-ports";
import { createTestEnv, type TestEnv } from "./testing/test-env";

async function route(env: TestEnv, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (t: string) => out.push(t), err: (t: string) => err.push(t) };
  const vars = { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir };
  const code = await main(["route", ...args, "--json"], io, undefined, fakeSafetyPorts, vars);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** Decides with one template, then asks the same state how many decisions it holds. */
async function decide(template: string, setup?: (env: TestEnv) => void) {
  const env = createTestEnv();
  try {
    setup?.(env);
    const result = await route(env, "decide", "--goal", "x", "--template", template);
    const stats = await route(env, "stats");
    return { ...result, recorded: JSON.parse(stats.out).open as number };
  } finally {
    env.cleanup();
  }
}

async function expectRefused(template: string, setup?: (env: TestEnv) => void) {
  const r = await decide(template, setup);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain(template);
  expect(r.recorded).toBe(0);
}

async function expectAccepted(template: string, setup?: (env: TestEnv) => void) {
  const r = await decide(template, setup);
  expect(r).toMatchObject({ code: 0, recorded: 1 });
  expect(JSON.parse(r.out).applied.template).toBe(template);
}

test("AC-1: refuses a template that does not exist and records no decision", async () => {
  for (const template of ["nope", "no-such-template"]) await expectRefused(template);
});

test("AC-2: keeps --template fast, and refuses a misspelling of it", async () => {
  await expectAccepted("fast");
  await expectRefused("fastt");
});

test("AC-3: accepts the user's own template, and still refuses an unknown name", async () => {
  const addOwn = (env: TestEnv) => {
    const dir = join(env.stateDir, "pipelines");
    mkdirSync(dir, { recursive: true });
    const builtin = join(import.meta.dir, "../templates/pipelines/fast.json");
    copyFileSync(builtin, join(dir, "team-own.json"));
  };
  await expectAccepted("team-own", addOwn);
  await expectRefused("team-other", addOwn);
});
