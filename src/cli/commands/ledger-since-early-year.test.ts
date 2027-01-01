import { expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { FakeRunLedger } from "../../testing/fake-run-ledger";
import { ledgerCommand } from "./ledger";

// Date.UTC reads the years 0-99 as 1900-1999, so a calendar check built on it calls these days
// impossible. They are real dates, and every run started after them.
test.each(["0001-01-01T00:00:00Z", "0001-01-01"])(
  "ledger list --since %s still lists the runs after it",
  async (since) => {
    const fake = new FakeRunLedger("local");
    await fake.append(
      { workId: "run-march", epoch: 1 },
      { type: "run_started", at: "2026-03-05T12:00:00.000Z", data: {} },
    );
    const io = captureIO();
    const ports = { ledger: () => ({ ledger: fake, index: fake, now: () => 0 }) };

    const code = await ledgerCommand.run(
      ["list", "--since", since],
      commandContext(io, undefined, {}, undefined, ports),
    );

    expect({ code, err: io.errLines.join("\n") }).toEqual({ code: 0, err: "" });
    expect(io.outLines.join("\n")).toContain("run-march");
  },
);
