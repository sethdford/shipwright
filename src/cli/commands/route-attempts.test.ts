import { expect, test } from "bun:test";
import type { RoutingLog, RoutingPorts, RoutingRecord } from "../../contexts/intelligence";
import { ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { FakeFileReader } from "../../testing/fake-file-reader";
import { routeCommand } from "./route";

async function decide(attempts: string) {
  const records: RoutingRecord[] = [];
  const log: RoutingLog = {
    read: async () => ok(records),
    append: async (r) => {
      records.push(r);
      return ok(undefined);
    },
  };
  const routing: RoutingPorts = { log, now: () => Date.UTC(2026, 10, 26) };
  const io = captureIO();
  const ctx = commandContext(io, undefined, {}, new FakeFileReader({}), { routing });
  const args = ["decide", "--goal", "x", "--attempts", attempts, "--json"];
  const code = await routeCommand.run(args, ctx);
  return { code, io, records };
}

test("AC-1: refuses --attempts above 5 and records no decision", async () => {
  for (const attempts of ["6", "99"]) {
    const { code, io, records } = await decide(attempts);
    expect(code).not.toBe(0);
    const err = io.errLines.join("\n");
    expect(err).toContain("--attempts");
    expect(err).toMatch(/\b1 (to|and) 5\b|\b1\s*(-|–|\.\.)\s*5\b/);
    expect(records).toHaveLength(0);
  }
});

test("AC-2: keeps --attempts 1 and 5, and refuses the next value, 6", async () => {
  for (const attempts of ["1", "5"]) {
    const { code, io, records } = await decide(attempts);
    expect(code).toBe(0);
    expect(JSON.parse(io.outLines[0] ?? "{}").applied.attempts).toBe(Number(attempts));
    expect(records).toHaveLength(1);
  }
  const over = await decide("6");
  expect(over.code).not.toBe(0);
  expect(over.records).toHaveLength(0);
});
