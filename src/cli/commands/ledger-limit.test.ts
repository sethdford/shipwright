import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { FakeRunLedger } from "../../testing/fake-run-ledger";
import { ledgerCommand } from "./ledger";

const ids = ["r1", "r2", "r3", "r4", "r5", "r6"];

/** Six runs, r6 the newest; returns a function that runs `ledger list` over them. */
async function sixRuns() {
  const fake = new FakeRunLedger("local");
  for (const [i, workId] of ids.entries()) {
    const at = `2026-10-1${i}T12:00:00Z`;
    await fake.append({ workId, epoch: 1 }, { type: "run_started", at, data: {} });
  }
  const ports = { ledger: () => ({ ledger: fake, index: fake, now: () => 0 }) };
  return async (...args: string[]) => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, ports);
    const rc = await ledgerCommand.run(["list", ...args], ctx);
    const out = io.outLines.join("\n");
    const listed = out.split("\n").flatMap((line) => line.match(/^r\d\b/)?.[0] ?? []);
    return { rc, listed, said: `${out}\n${io.errLines.join("\n")}` };
  };
}

describe("shipwright ledger list --limit", () => {
  for (const value of ["-1", "0", "1.5", "abc"]) {
    test(`AC-1: refuses --limit ${value} and names the value`, async () => {
      const list = await sixRuns();
      const res = await list("--limit", value);
      expect(res.rc).not.toBe(0);
      expect(res.said).toContain(value);
      expect(res.listed).toEqual([]);
    });
  }

  test("AC-2: a good limit caps the list and no limit lists all, while -7 is refused", async () => {
    const list = await sixRuns();
    const newestFirst = [...ids].reverse();
    for (const n of [1, 5, 50]) {
      const res = await list("--limit", String(n));
      expect(res.rc).toBe(0);
      expect(res.listed).toEqual(newestFirst.slice(0, n));
    }
    const all = await list();
    expect(all.rc).toBe(0);
    expect(all.listed).toEqual(newestFirst);

    const bad = await list("--limit", "-7");
    expect(bad.rc).not.toBe(0);
    expect(bad.said).toContain("-7");
  });
});
