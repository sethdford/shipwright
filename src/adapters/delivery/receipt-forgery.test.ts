/** `prove attest` must refuse a well-formed receipt that no trusted key sealed (ADR-0044). */

import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runProveAttest, signMachineProofReceipt } from "../../contexts/quality";
import type { WorkspaceStore } from "../../shared/kernel/ports";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { FsWorkspaceStore } from "../state/fs-workspace-store";

const SHA = "a".repeat(64);

type Run = (
  args: readonly string[],
  ws: WorkspaceStore,
  io: { out(line: string): void; err(line: string): void },
) => Promise<number>;

async function call(run: Run, ws: WorkspaceStore, args: readonly string[]) {
  const lines: string[] = [];
  const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l) };
  const code = await run([...args, "--json"], ws, io);
  return { code, data: JSON.parse(lines.join("\n")) as Record<string, unknown> };
}

async function inWorkspace(
  body: (ws: FsWorkspaceStore, save: (name: string, value: unknown) => string) => Promise<void>,
): Promise<void> {
  const env = createTestEnv();
  try {
    const ws = new FsWorkspaceStore(new BunProcessRunner(), { HOME: env.home }, env.root);
    await body(ws, (name, value) => {
      const path = join(env.root, name);
      writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
      return path;
    });
  } finally {
    env.cleanup();
  }
}

const machineReceipt = signMachineProofReceipt(
  {
    commitSha: "never-verified",
    leanTheoremsAudited: 25,
    lean4CicExportSha256: SHA,
    lean4CicTheoremsRechecked: 9,
    tcbBinarySha256: SHA,
    tcbElfMerkleRoot: SHA,
    seccompBpfInstructions: 46,
    seccompBpfProvedUnsat: true,
    rlimitsEnforced: true,
    bitBlastLratSteps: 28,
  },
  "attacker",
);

describe("receipts no trusted key sealed", () => {
  test("prove attest refuses a forged receipt that is otherwise intact", () =>
    inWorkspace(async (ws, save) => {
      const res = await call(runProveAttest, ws, ["--verify", save("forged.json", machineReceipt)]);
      expect(res.code).toBe(2);
      expect(res.data).toMatchObject({ verified: false, intact: true, sealedByTrustedKey: false });
    }));

  test("a seal copied from another receipt does not help", () =>
    inWorkspace(async (ws, save) => {
      const seal = await ws.receiptKeys.seal("machine-proof", SHA);
      const path = save("copied.json", { ...machineReceipt, seal });
      expect((await call(runProveAttest, ws, ["--verify", path])).code).toBe(2);
    }));
});
