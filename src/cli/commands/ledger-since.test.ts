import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { FakeRunLedger } from "../../testing/fake-run-ledger";
import { ledgerCommand } from "./ledger";

/** Runs `ledger list --since <since>` over three runs; a thrown error counts as exit 1, as in main. */
async function listSince(since: string) {
  const fake = new FakeRunLedger("local");
  for (const [workId, at] of [
    ["run-old", "2025-12-31T23:00:00.000Z"],
    ["run-newyear", "2026-01-01T08:00:00.000Z"],
    ["run-march", "2026-03-05T12:00:00.000Z"],
  ] as const) {
    await fake.append({ workId, epoch: 1 }, { type: "run_started", at, data: {} });
  }
  const io = captureIO();
  const ports = { ledger: () => ({ ledger: fake, index: fake, now: () => 0 }) };
  let code: number;
  try {
    code = await ledgerCommand.run(
      ["list", "--since", since],
      commandContext(io, undefined, {}, undefined, ports),
    );
  } catch (error) {
    code = 1;
    io.err(error instanceof Error ? error.message : String(error));
  }
  const out = io.outLines.join("\n");
  const ids = ["run-old", "run-newyear", "run-march"].filter((id) => out.includes(id));
  return { code, out, ids, err: io.errLines.join("\n") };
}

async function expectRefused(value: string) {
  const res = await listSince(value);
  expect(res.code).not.toBe(0);
  expect(res.err).toContain(value);
  expect(res.out).not.toContain("No ledger runs found");
}

describe("shipwright ledger list --since", () => {
  test.each(["notadate", "yesterday"])("AC-1: refuses %s and names it", async (value) => {
    await expectRefused(value);
  });

  test("AC-2: filters by a date or a full ISO time, and refuses an impossible date", async () => {
    for (const [since, expected] of [
      ["2026-01-01", ["run-newyear", "run-march"]],
      ["2026-02-01T00:00:00Z", ["run-march"]],
      ["2026-01-01T09:30:00.000Z", ["run-march"]],
      ["2025-01-01", ["run-old", "run-newyear", "run-march"]],
    ] as const) {
      const res = await listSince(since);
      expect({ since, code: res.code, ids: res.ids }).toEqual({
        since,
        code: 0,
        ids: [...expected],
      });
    }
    await expectRefused("2026-13-45");
  });
});
