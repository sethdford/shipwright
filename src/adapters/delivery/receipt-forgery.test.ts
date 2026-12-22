/** Every `verify` command must refuse a well-formed receipt that no trusted key sealed (ADR-0044). */
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAutopilotReceipt, runAutopilotCommand } from "../../contexts/delivery";
import {
  complianceSha256Hex,
  createBoundEnclaveQuote,
  createZkDisclosureProof,
  runComplyCommand,
  runEnclaveCommand,
  runZkCommand,
  signComplianceBundle,
} from "../../contexts/governance";
import {
  createProofCarryingA2AHandoff,
  meshSha256Hex,
  runMeshCommand,
} from "../../contexts/integrations";
import {
  runProveAttest,
  runSupplyChainCommand,
  signMachineProofReceipt,
  signSupplyChainReceipt,
} from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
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

const supplyReceipt = signSupplyChainReceipt(
  {
    releaseTag: "v99",
    sbomSha256: SHA,
    lockfileSha256: SHA,
    packageCount: 1,
    reachableCriticalOrHighCves: 0,
    elfBinarySha256: SHA,
    elfMerkleRoot: SHA,
    elfHardened: true,
    hermeticSandboxProved: true,
  },
  "attacker",
);

const control = (framework: "SOC2" | "ISO27001" | "HIPAA") => ({
  framework,
  controlId: "x",
  title: "x",
  passed: true,
  evidenceDigest: SHA,
});

const complianceBundle = signComplianceBundle(
  {
    organization: "o",
    releaseTag: "v99",
    mlGatePassed: true,
    financialConservationProved: true,
    controls: [control("SOC2"), control("ISO27001"), control("HIPAA")],
  },
  "attacker",
);

const disclosure = createZkDisclosureProof({
  statementId: "forged",
  claims: [{ key: "soc2_controls_passed", value: "true" }],
  discloseKeys: ["soc2_controls_passed"],
  witnessSeed: "attacker",
});

const handoff = createProofCarryingA2AHandoff({
  taskId: "t",
  fromAgent: "a",
  toAgent: "b",
  targetRepo: "o/r",
  fleetMerkleRoot: SHA,
  payloadDigest: meshSha256Hex("payload"),
  seed: "attacker",
});

const quote = createBoundEnclaveQuote({
  platform: "amd-sev-snp",
  measurementSha256: SHA,
  tcbVersion: 9,
  debugDisabled: true,
  nonce: "n",
  boundReceiptDigest: SHA,
  seed: "attacker",
});

const autopilot = createAutopilotReceipt(
  {
    runId: "auto-1",
    service: "checkout-api",
    logOldRoot: SHA,
    logNewRoot: SHA,
    stages: {
      shadowDbReplayProved: true,
      runtimeDriftCaught: true,
      z3RollbackSafe: true,
      fencedRollbackApplied: true,
      staleFenceRejected: true,
      transparencyConsistencyProved: true,
      zkCircuitConservationProved: true,
    },
  },
  complianceSha256Hex,
);

/** Verifying a file never touches the queue. */
const runAutopilot: Run = (args, ws, io) => runAutopilotCommand(args, ws, {} as Durability, io);

const FORGERIES: readonly [string, Run, unknown, (path: string) => readonly string[]][] = [
  ["prove attest", runProveAttest, machineReceipt, (p) => ["--verify", p]],
  ["supply-chain", runSupplyChainCommand, supplyReceipt, (p) => ["verify", "--receipt", p]],
  ["comply", runComplyCommand, complianceBundle, (p) => ["verify", "--bundle", p]],
  ["zk", runZkCommand, disclosure, (p) => ["verify", "--proof", p]],
  [
    "enclave",
    runEnclaveCommand,
    quote,
    (p) => ["verify-quote", "--file", p, "--expected-measurement", SHA],
  ],
  ["autopilot", runAutopilot, autopilot, (p) => ["verify", "--file", p]],
  ["mesh", runMeshCommand, handoff, (p) => ["verify-handoff", "--file", p]],
];

describe("receipts no trusted key sealed", () => {
  test.each(FORGERIES)(
    "%s refuses a forged receipt that is otherwise intact",
    (_, run, forged, argv) =>
      inWorkspace(async (ws, save) => {
        const res = await call(run, ws, argv(save("forged.json", forged)));
        expect(res.code).toBe(2);
        expect(res.data).toMatchObject({
          verified: false,
          intact: true,
          sealedByTrustedKey: false,
        });
      }),
  );

  test("a seal copied from another receipt does not help", () =>
    inWorkspace(async (ws, save) => {
      const seal = await ws.receiptKeys.seal("machine-proof", SHA);
      const path = save("copied.json", { ...machineReceipt, seal });
      expect((await call(runProveAttest, ws, ["--verify", path])).code).toBe(2);
    }));
});

describe("receipts sealed on this machine", () => {
  test("mesh seal then verify accepts the handoff and rejects an edit", () =>
    inWorkspace(async (ws, save) => {
      const path = save("handoff.json", handoff);
      expect((await call(runMeshCommand, ws, ["seal", "--file", path])).code).toBe(0);
      expect((await call(runMeshCommand, ws, ["verify-handoff", "--file", path])).code).toBe(0);
      const edited = { ...JSON.parse(readFileSync(path, "utf8")), targetRepo: "evil/r" };
      const bad = save("edited.json", edited);
      expect((await call(runMeshCommand, ws, ["verify-handoff", "--file", bad])).code).toBe(2);
    }));

  test("zk seals a disclosure over a real bundle, never over the sample claims", () =>
    inWorkspace(async (ws, save) => {
      const bundle = save("bundle.json", { claims: { reachable_high_cves: 0, secret_plan: "x" } });
      const out = join(ws.cwd, "proof.json");
      const prove = ["prove", "--bundle", bundle, "--out", out];
      expect((await call(runZkCommand, ws, prove)).code).toBe(0);
      expect((await call(runZkCommand, ws, ["verify", "--proof", out])).code).toBe(0);
      const demo = await call(runZkCommand, ws, ["demo", "--out", out]);
      expect(demo.data.sampleData).toBe(true);
      expect((await call(runZkCommand, ws, ["verify", "--proof", out])).code).toBe(2);
    }));
});
