import { expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { FakeRunLedger } from "../../testing/fake-run-ledger";
import { ledgerCommand } from "./ledger";

test("ledger list --since keeps a run that started at exactly that time", async () => {
  const at = "2026-01-01T08:00:00.000Z";
  const fake = new FakeRunLedger("local");
  await fake.append({ workId: "run-exact", epoch: 1 }, { type: "run_started", at, data: {} });
  const io = captureIO();
  const ports = { ledger: () => ({ ledger: fake, index: fake, now: () => 0 }) };
  const code = await ledgerCommand.run(
    ["list", "--since", at],
    commandContext(io, undefined, {}, undefined, ports),
  );
  expect(code).toBe(0);
  expect(io.outLines.join("\n")).toContain("run-exact");
});
