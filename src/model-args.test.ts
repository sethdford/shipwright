import { expect, test } from "bun:test";
import { main } from "./main";
import { fakeSafetyPorts } from "./testing/fake-safety-ports";
import { createTestEnv } from "./testing/test-env";

async function sw(...argv: string[]) {
  const env = createTestEnv();
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (t: string) => out.push(t), err: (t: string) => err.push(t) };
  try {
    const vars = { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir };
    const code = await main(argv, io, undefined, fakeSafetyPorts, vars);
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    env.cleanup();
  }
}

const decide = ["route", "decide", "--goal", "x"];

test("AC-1: route decide prints a route with the model named by --model", async () => {
  for (const model of ["opus", "haiku"]) {
    const r = await sw(...decide, "--model", model);
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(r.out).toContain(`model ${model}`);
  }
});

test("AC-2: route decide accepts a model name for --escalate-from", async () => {
  for (const model of ["sonnet", "haiku"]) {
    expect(await sw(...decide, "--escalate-from", model)).toMatchObject({ code: 0, err: "" });
  }
});

// Each command stops at a later, unrelated check, so no agent is ever started.
test.each([
  [["tournament", "--model", "opus"], "--goal-file is required"],
  [["tournament", "--judge-model", "sonnet"], "--goal-file is required"],
  [["env", "init", "--model", "opus", "--ref", "-bad"], "--ref is not a git ref"],
  [["env", "init", "--model=sonnet", "--ref", "-bad"], "--ref is not a git ref"],
])("AC-3: %p gets past the number check to the command's own checks", async (argv, message) => {
  const r = await sw(...argv);
  expect(r.code).toBe(2);
  expect(r.err).toContain(message);
  expect(r.err).not.toContain("needs a number");
});

test("AC-4: number options still refuse a word, also beside a model name", async () => {
  const cases: [string[], string][] = [
    [[...decide, "--issue", "abc"], "--issue"],
    [[...decide, "--model", "opus", "--issue", "abc"], "--issue"],
    [[...decide, "--model", "opus", "--attempts", "abc"], "--attempts"],
    [["tournament", "--model", "opus", "--max-turns", "many"], "--max-turns"],
  ];
  for (const [argv, flag] of cases) {
    const r = await sw(...argv);
    expect(r.code).toBe(2);
    expect(r.err).toContain(`${flag} needs a number`);
  }
});
