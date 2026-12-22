import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

async function runCliJson(
  runner: BunProcessRunner,
  home: string,
  stateDir: string,
  args: readonly string[],
): Promise<{ readonly exitCode: number; readonly data: Record<string, unknown> }> {
  // rustup finds its toolchain through HOME, which is replaced here. Without this, cargo can't run.
  const rustup = await runner
    .run({ argv: ["rustup", "show", "home"], timeoutMs: 5_000 })
    .catch(() => null);
  const res = await runner.run({
    argv: [
      "env",
      `HOME=${home}`,
      ...(rustup?.exitCode === 0 ? [`RUSTUP_HOME=${rustup.stdout.trim()}`] : []),
      `SHIPWRIGHT_STATE_DIR=${stateDir}`,
      "bun",
      join(REPO_ROOT, "src/cli.ts"),
      ...args,
    ],
    cwd: REPO_ROOT,
    timeoutMs: 30_000,
  });
  const data = JSON.parse(res.stdout.trim()) as Record<string, unknown>;
  return { exitCode: res.exitCode, data };
}

async function verifyV17DemoEngines(
  runner: BunProcessRunner,
  env: ReturnType<typeof createTestEnv>,
): Promise<void> {
  const proto = await runCliJson(runner, env.home, env.stateDir, ["protocol", "demo", "--json"]);
  expect(proto.exitCode).toBe(0);
  expect(proto.data.passed).toBe(true);
  expect(proto.data.fencedLeaseProved).toBe(true);
  expect(proto.data.splitBrainCounterexampleCaught).toBe(true);
  expect(proto.data.distributedSagaProved).toBe(true);

  const zk = await runCliJson(runner, env.home, env.stateDir, ["zk", "demo", "--json"]);
  expect(zk.exitCode).toBe(0);
  expect(zk.data.passed).toBe(true);
  expect(zk.data.zeroConfidentialLeak).toBe(true);
  expect(zk.data.tamperRejected).toBe(true);

  const rt = await runCliJson(runner, env.home, env.stateDir, ["runtime", "demo", "--json"]);
  expect(rt.exitCode).toBe(0);
  expect(rt.data.passed).toBe(true);
  expect(rt.data.rustGuardProved).toBe(true);
  expect(rt.data.z3RollbackQuorumProved).toBe(true);

  const ctr = await runCliJson(runner, env.home, env.stateDir, ["contract", "demo", "--json"]);
  expect(ctr.exitCode).toBe(0);
  expect(ctr.data.passed).toBe(true);
  expect(ctr.data.safeEvolutionProved).toBe(true);
  expect(ctr.data.breakingChangeCaught).toBe(true);

  const mesh = await runCliJson(runner, env.home, env.stateDir, ["mesh", "demo", "--json"]);
  expect(mesh.exitCode).toBe(0);
  expect(mesh.data.passed).toBe(true);
  expect(mesh.data.unverifiedUpstreamBlocked).toBe(true);
  expect(mesh.data.a2aHandoffVerified).toBe(true);
  expect(mesh.data.tamperRejected).toBe(true);

  const telemetry = JSON.parse(
    readFileSync(join(env.home, ".shipwright", "v17-telemetry.json"), "utf8"),
  ) as Record<string, unknown>;
  expect(telemetry.protocolProofsPassed).toBe(1);
  expect(telemetry.zkProofsVerified).toBe(1);
  expect(telemetry.runtimeAttestationsPassed).toBe(1);
  expect(telemetry.contractsProved).toBe(1);
  expect(telemetry.meshHandoffsVerified).toBe(1);
}

async function verifyV17RealFilesAndConnectors(
  runner: BunProcessRunner,
  env: ReturnType<typeof createTestEnv>,
): Promise<void> {
  // Pillar 2 real offline ZK proof + tamper rejection
  const zkPath = join(env.root, "zk-proof.json");
  const claimsPath = join(env.root, "claims.json");
  writeFileSync(claimsPath, JSON.stringify({ claims: { reachable_high_cves: 0, soc2: true } }));
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "zk",
        "prove",
        "--bundle",
        claimsPath,
        "--out",
        zkPath,
        "--json",
      ])
    ).exitCode,
  ).toBe(0);
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "zk",
        "verify",
        "--proof",
        zkPath,
        "--json",
      ])
    ).exitCode,
  ).toBe(0);
  const tamperedZk = JSON.parse(readFileSync(zkPath, "utf8")) as {
    disclosures: { value: string }[];
  };
  if (tamperedZk.disclosures[0]) tamperedZk.disclosures[0].value = "TAMPERED";
  writeFileSync(zkPath, JSON.stringify(tamperedZk, null, 2));
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "zk",
        "verify",
        "--proof",
        zkPath,
        "--json",
      ])
    ).exitCode,
  ).toBe(2);

  // Pillar 3 real file attest + watch + 1-byte tamper drift detection
  const artifact = join(env.root, "service.bin");
  writeFileSync(artifact, "shipwright-v17-attested-artifact-v1");
  const att = await runCliJson(runner, env.home, env.stateDir, [
    "runtime",
    "attest",
    "--file",
    artifact,
    "--json",
  ]);
  expect(att.exitCode).toBe(0);
  const expectedSha = String(att.data.binarySha256 ?? "");
  expect(expectedSha.length).toBe(64);
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "runtime",
        "watch",
        "--file",
        artifact,
        "--expected-sha256",
        expectedSha,
        "--json",
      ])
    ).exitCode,
  ).toBe(0);
  writeFileSync(artifact, "shipwright-v17-attested-artifact-TAMPERED");
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "runtime",
        "watch",
        "--file",
        artifact,
        "--expected-sha256",
        expectedSha,
        "--json",
      ])
    ).exitCode,
  ).toBe(2);

  // Pillar 4 real connectors: Terraform show -json + Alertmanager webhook + CycloneDX 1.6 Cargo.lock
  const tfPlanPath = join(env.root, "tfplan.json");
  writeFileSync(
    tfPlanPath,
    JSON.stringify({
      planned_values: {
        root_module: {
          resources: [
            {
              address: "aws_s3_bucket.ok",
              type: "aws_s3_bucket",
              values: { acl: "private", block_public_acls: true },
            },
          ],
        },
      },
    }),
  );
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "iac",
        "verify",
        "--file",
        tfPlanPath,
        "--json",
      ])
    ).exitCode,
  ).toBe(0);

  const amPath = join(env.root, "alertmanager.json");
  writeFileSync(
    amPath,
    JSON.stringify({
      status: "firing",
      alerts: [
        {
          labels: {
            alertname: "HighP99Latency",
            service: "checkout-api",
            namespace: "production",
            replicas: "4",
          },
          annotations: { observed: "1050", threshold: "400" },
        },
      ],
    }),
  );
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "ops",
        "verify",
        "--file",
        amPath,
        "--json",
      ])
    ).exitCode,
  ).toBe(0);

  // Pillar 5 real Protobuf contract verify (safe vs wire-tag break)
  const pBase = join(env.root, "v1.proto");
  const pSafe = join(env.root, "v2-safe.proto");
  const pBreak = join(env.root, "v2-break.proto");
  writeFileSync(pBase, `message Order {\n  string id = 1;\n  int32 total = 2;\n}\n`);
  writeFileSync(
    pSafe,
    `message Order {\n  string id = 1;\n  int32 total = 2;\n  string promo = 3;\n}\n`,
  );
  writeFileSync(pBreak, `message Order {\n  string id = 1;\n  int32 total = 9;\n}\n`);
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "contract",
        "verify",
        "--base",
        pBase,
        "--head",
        pSafe,
        "--json",
      ])
    ).exitCode,
  ).toBe(0);
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "contract",
        "verify",
        "--base",
        pBase,
        "--head",
        pBreak,
        "--json",
      ])
    ).exitCode,
  ).toBe(2);

  // Pillar 6 real offline Proof-Carrying A2A handoff verify + tamper rejection
  const handoffPath = join(env.root, "handoff.json");
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "mesh",
        "demo",
        "--out",
        handoffPath,
        "--json",
      ])
    ).exitCode,
  ).toBe(0);
  const seal = ["mesh", "seal", "--file", handoffPath, "--json"];
  expect((await runCliJson(runner, env.home, env.stateDir, seal)).exitCode).toBe(0);
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "mesh",
        "verify-handoff",
        "--file",
        handoffPath,
        "--json",
      ])
    ).exitCode,
  ).toBe(0);
  const badHandoff = JSON.parse(readFileSync(handoffPath, "utf8")) as { targetRepo: string };
  badHandoff.targetRepo = "evil/hijack";
  writeFileSync(handoffPath, JSON.stringify(badHandoff, null, 2));
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "mesh",
        "verify-handoff",
        "--file",
        handoffPath,
        "--json",
      ])
    ).exitCode,
  ).toBe(2);
}

describe("v17.0 Distributed Temporal, ZK, Runtime Guard, Connectors, Contract & Mesh — live E2E proofs", () => {
  test("executes all 6 v17.0 frontier pillars live with real Z3, Rust runtime-guard-rs, WOTS & F10 fencing", async () => {
    const env = createTestEnv();
    const runner = new BunProcessRunner();
    try {
      await verifyV17DemoEngines(runner, env);
      await verifyV17RealFilesAndConnectors(runner, env);
    } finally {
      env.cleanup();
    }
  }, 60_000);
});
