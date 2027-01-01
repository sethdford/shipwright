import { expect, test } from "bun:test";
import type { RoutingLog, RoutingPorts, RoutingRecord } from "../../contexts/intelligence";
import { ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { FakeFileReader } from "../../testing/fake-file-reader";
import { routeCommand } from "./route";

const KNOWN = [
  ...["auth", "invalid_input", "environment", "transient", "budget", "max_turns", "refusal"],
  ...["schema", "truncated", "timeout", "execution", "contamination", "unknown"],
];
const DECIDE = ["decide", "--goal", "docs: fix typo", "--json"];

function setup() {
  const records: RoutingRecord[] = [];
  const log: RoutingLog = {
    read: async () => ok(records),
    append: async (r) => {
      records.push(r);
      return ok(undefined);
    },
  };
  const routing: RoutingPorts = { log, now: () => Date.UTC(2026, 10, 26) };
  const run = async (args: string[]) => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, new FakeFileReader({}), { routing });
    const code = await routeCommand.run(args, ctx);
    return { code, out: io.outLines, text: [...io.outLines, ...io.errLines].join("\n") };
  };
  const decide = async (extra: string[] = []) => {
    const r = await run([...DECIDE, ...extra]);
    expect(r.code).toBe(0);
    return JSON.parse(r.out[0] ?? "{}");
  };
  return { records, run, decide };
}

function expectRefused(r: { code: number; text: string }, value: string) {
  expect(r.code).not.toBe(0);
  expect(r.text).toContain(value);
  for (const known of KNOWN) expect(r.text).toContain(known);
}

test("AC-1: decide refuses an unknown failure class and records no decision", async () => {
  for (const value of ["nope", "budgte"]) {
    const { run, records } = setup();
    expectRefused(await run([...DECIDE, "--failure-class", value]), value);
    expect(records).toHaveLength(0);
  }
});

test("AC-2: outcome refuses an unknown failure class and records no outcome", async () => {
  const { run, decide, records } = setup();
  const { id } = await decide();
  for (const value of ["nope", "time_out"]) {
    const args = ["outcome", "--decision", id, "--result", "failure", "--failure-class", value];
    expectRefused(await run(args), value);
    expect(records).toHaveLength(1);
  }
});

test("AC-3: known classes work as before while near-misses are refused", async () => {
  for (const known of KNOWN) {
    const { run, decide, records } = setup();
    const d = await decide(["--failure-class", known]);
    const tier = known === "budget" || known === "max_turns" ? "small" : "trivial";
    expect(d.difficulty.tier).toBe(tier);
    const args = ["outcome", "--decision", d.id, "--result", "failure", "--failure-class", known];
    expect((await run(args)).code).toBe(0);
    expect(records).toHaveLength(2);
  }
  for (const value of ["budgett", "max-turns"]) {
    const { run, records } = setup();
    expectRefused(await run([...DECIDE, "--failure-class", value]), value);
    expect(records).toHaveLength(0);
  }
});
