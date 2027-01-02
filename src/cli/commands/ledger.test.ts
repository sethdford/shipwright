import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { FakeRunLedger } from "../../testing/fake-run-ledger";
import { checkArgs } from "../refuse-args";
import { ledgerCommand } from "./ledger";

describe("shipwright ledger CLI (W2-08 / W2-09)", () => {
  test("appends, reads with scope, and lists runs via RunIndex", async () => {
    const fake = new FakeRunLedger("shared");
    const ports = {
      ledger: () => ({ ledger: fake, index: fake, now: () => Date.parse("2026-10-16T12:00:00Z") }),
    };

    const io1 = captureIO();
    const rc1 = await ledgerCommand.run(
      [
        "append",
        "--run-id",
        "50695425635",
        "--type",
        "run_started",
        "--data",
        JSON.stringify({ repo: "sethdford/shipwright", issue: 42, template: "fast", mode: "M2" }),
        "--json",
      ],
      commandContext(io1, undefined, {}, undefined, ports),
    );
    expect(rc1).toBe(0);
    expect(JSON.parse(io1.outLines[0] ?? "{}")).toMatchObject({
      runId: "50695425635",
      seq: 1,
      type: "run_started",
    });

    const io2 = captureIO();
    const rc2 = await ledgerCommand.run(
      ["read", "--run-id", "50695425635", "--json"],
      commandContext(io2, undefined, {}, undefined, ports),
    );
    expect(rc2).toBe(0);
    expect(JSON.parse(io2.outLines[0] ?? "{}")).toMatchObject({
      scope: "shared",
      runId: "50695425635",
    });

    const io3 = captureIO();
    const rc3 = await ledgerCommand.run(
      ["list", "--issue", "42", "--json"],
      commandContext(io3, undefined, {}, undefined, ports),
    );
    expect(rc3).toBe(0);
    expect(JSON.parse(io3.outLines[0] ?? "[]")).toHaveLength(1);
  });

  test.each(["-1", "0", "1.5"])("list --limit %s is a usage error, before any query", async (v) => {
    const io = captureIO();
    // No ledger ports are given, so reaching the ledger would throw.
    const rc = await ledgerCommand.run(["list", "--limit", v], commandContext(io));
    expect(rc).toBe(2);
    expect(io.errLines).toEqual([`✗ --limit must be a whole number above 0, not "${v}"`]);
    expect(io.outLines).toEqual([]);
  });

  test("list --limit=-1 is refused the same way once the CLI has split it", async () => {
    const io = captureIO();
    const ctx = commandContext(io);
    const args = await checkArgs(ledgerCommand, ["list", "--limit=-1"], ctx);
    expect(args.ok).toBe(true);
    if (args.ok) expect(await ledgerCommand.run(args.value, ctx)).toBe(2);
    expect(io.errLines[0]).toContain('"-1"');
  });

  test("rejects traversal run IDs with exit code 1", async () => {
    const fake = new FakeRunLedger("local");
    const io = captureIO();
    const rc = await ledgerCommand.run(
      ["read", "--run-id", "../etc/passwd"],
      commandContext(io, undefined, {}, undefined, {
        ledger: () => ({ ledger: fake, index: fake, now: () => 0 }),
      }),
    );
    expect(rc).toBe(1);
    expect(io.errLines[0]).toContain("Invalid runId");
  });

  test("append --scope bogus exits non-zero, names value, and appends nothing", async () => {
    const fake = new FakeRunLedger("local");
    const io = captureIO();
    const rc = await ledgerCommand.run(
      ["append", "--run-id", "r1", "--type", "decision", "--data", "{}", "--scope", "bogus"],
      commandContext(io, undefined, {}, undefined, {
        ledger: () => ({ ledger: fake, index: fake, now: () => 0 }),
      }),
    );
    expect(rc).toBe(2);
    expect(io.errLines[0]).toContain("bogus");
    expect(io.outLines).toEqual([]);
    const listRes = await fake.listRuns({});
    expect(listRes.ok && listRes.value).toEqual([]);
  });
});
