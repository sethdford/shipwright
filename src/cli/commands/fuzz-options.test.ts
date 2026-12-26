import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { BunProcessRunner } from "../../adapters/process/bun-process-runner";
import { ProcessFuzzPort } from "../../adapters/quality/process-fuzz-port";
import { type FuzzDeps, runFuzzCommand } from "../../contexts/quality";
import { createTestEnv, type TestEnv } from "../../testing/test-env";

let env: TestEnv;
let repo: string;
const PATH = "/usr/local/bin:/usr/bin:/bin";

beforeEach(() => {
  env = createTestEnv();
  repo = join(env.root, "repo");
  mkdirSync(repo, { recursive: true });
});
afterEach(() => env.cleanup());

async function fuzz(...args: string[]) {
  const [out, wrong]: [string[], string[]] = [[], []];
  const files = new Map<string, string>();
  const deps: FuzzDeps = {
    port: new ProcessFuzzPort(new BunProcessRunner(), { PATH }, () => repo),
    store: {
      home: "/home",
      readText: async (p) => files.get(p) ?? null,
      writeText: async (p, c) => void files.set(p, c),
    },
  };
  const io = { out: (t: string) => void out.push(t), err: (t: string) => void wrong.push(t) };
  const code = await runFuzzCommand(args, io, () => deps);
  return { code, out: out.join(""), wrong: wrong.join("") };
}

test("AC-1: a bad --kind is refused naming the value and the three kinds", async () => {
  for (const bad of ["bogus", "text"]) {
    const run = await fuzz("corpus", "--kind", bad);
    expect(run.code).not.toBe(0);
    expect(run.wrong).toContain(bad);
    for (const k of ["string", "number", "json"]) expect(run.wrong).toContain(k);
    expect(run.out).not.toContain("Generated");
  }
});

test("AC-2: --seed 0 is used as seed 0", async () => {
  const zero = await fuzz("corpus", "--seed", "0", "--json");
  const def = await fuzz("corpus", "--json");
  expect(zero.code).toBe(0);
  expect(zero.out).toMatch(/"seed": 0\b/);
  expect(def.out).toMatch(/"seed": 42\b/);
  expect(zero.out).not.toBe(def.out);
});

test("AC-2: a seed that is not a whole number is refused naming the value", async () => {
  for (const bad of ["1.5", "-1", "abc", "0x2A", "1e3"]) {
    const run = await fuzz("corpus", "--seed", bad);
    expect(run.code).not.toBe(0);
    expect(run.wrong).toContain("--seed");
    expect(run.wrong).toContain(bad);
  }
  const blank = await fuzz("corpus", "--seed", " ");
  expect(blank.code).not.toBe(0);
  expect(blank.wrong).toContain("--seed");
});

test("AC-3: --iterations below 1 or not whole is refused naming the value", async () => {
  for (const bad of ["-5", "0", "2.5", "1e2", "abc"]) {
    const run = await fuzz("self-test", "--iterations", bad);
    expect(run.code).not.toBe(0);
    expect(run.wrong).toContain("--iterations");
    expect(run.wrong).toContain(bad);
    expect(run.out).not.toContain("PASS");
  }
});

test("AC-4: defaults stay string, 80 iterations, seed 42; other kinds work", async () => {
  const run = await fuzz("corpus", "--json");
  expect(run.code).toBe(0);
  expect(run.out).toMatch(/"kind": "string"/);
  expect(run.out).toMatch(/"seed": 42\b/);
  expect(run.out).toMatch(/\b80\b/);
  for (const kind of ["number", "json"]) {
    const r = await fuzz("corpus", "--kind", kind, "--json");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`"kind": "${kind}"`);
  }
});
