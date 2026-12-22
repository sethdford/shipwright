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
  const res = await runner.run({
    argv: [
      "env",
      `HOME=${home}`,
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

function readV16Telemetry(home: string): Record<string, unknown> {
  const path = join(home, ".shipwright", "v16-telemetry.json");
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

async function verifyOpsAndDataRealFiles(
  runner: BunProcessRunner,
  env: ReturnType<typeof createTestEnv>,
): Promise<void> {
  const opsSafe = await runCliJson(runner, env.home, env.stateDir, [
    "ops",
    "verify",
    "--target",
    "checkout-api",
    "--namespace",
    "production",
    "--observed",
    "950",
    "--threshold",
    "500",
    "--replicas",
    "4",
    "--json",
  ]);
  expect(opsSafe.exitCode).toBe(0);
  expect(opsSafe.data.passed).toBe(true);

  const opsBad = await runCliJson(runner, env.home, env.stateDir, [
    "ops",
    "verify",
    "--target",
    "kube-apiserver",
    "--namespace",
    "kube-system",
    "--replicas",
    "4",
    "--json",
  ]);
  expect(opsBad.exitCode).toBe(2);
  expect(opsBad.data.passed).toBe(false);

  const baseCols = [
    { name: "order_id", type: "int", nullable: false, classification: "INTERNAL" },
    { name: "email", type: "text", nullable: false, classification: "PII" },
  ];
  const nextCols = [
    { name: "order_id", type: "bigint", nullable: false, classification: "INTERNAL" },
    { name: "email", type: "text", nullable: false, classification: "PII" },
  ];
  const edge = {
    sourceTable: "raw",
    sourceColumn: "email",
    sourceClass: "PII",
    sinkTable: "pub",
    sinkMaxClass: "PUBLIC",
  };
  const safeDataPath = join(env.root, "safe-pipeline.json");
  const leakyDataPath = join(env.root, "leaky-pipeline.json");
  writeFileSync(
    safeDataPath,
    JSON.stringify({
      baselineSchema: baseCols,
      nextSchema: nextCols,
      lineage: [{ ...edge, declassifier: "hash_sha256" }],
      metrics: {
        baselineRows: 1000,
        candidateRows: 1002,
        revenueCents: 5000,
        creditsCents: 5000,
        debitsCents: 5000,
        nullCount: 0,
        maxNullRateBps: 50,
        maxRowDriftBps: 100,
      },
    }),
  );
  writeFileSync(
    leakyDataPath,
    JSON.stringify({
      baselineSchema: baseCols,
      nextSchema: nextCols,
      lineage: [{ ...edge, declassifier: "none" }],
    }),
  );
  const dSafe = await runCliJson(runner, env.home, env.stateDir, [
    "data",
    "verify",
    "--file",
    safeDataPath,
    "--json",
  ]);
  expect(dSafe.exitCode).toBe(0);
  expect(dSafe.data.passed).toBe(true);
  const dLeak = await runCliJson(runner, env.home, env.stateDir, [
    "data",
    "verify",
    "--file",
    leakyDataPath,
    "--json",
  ]);
  expect(dLeak.exitCode).toBe(2);
  expect(dLeak.data.passed).toBe(false);
}

async function verifyIacAndMigrateRealFiles(
  runner: BunProcessRunner,
  env: ReturnType<typeof createTestEnv>,
): Promise<void> {
  const safeTf = join(env.root, "main.tf");
  const badTf = join(env.root, "bad.tf");
  const safeYaml = join(env.root, "deploy.yaml");
  const badYaml = join(env.root, "bad.yaml");
  writeFileSync(
    safeTf,
    `resource "aws_s3_bucket" "data" {\n  acl = "private"\n  kms_key_id = "kms-1"\n}\n`,
  );
  writeFileSync(
    badTf,
    `resource "aws_security_group" "db" {\n  cidr_blocks = ["0.0.0.0/0"]\n  from_port = 5432\n}\n`,
  );
  writeFileSync(
    safeYaml,
    `kind: Deployment\nmetadata:\n  name: api\nspec:\n  containers:\n    - name: api\n      securityContext:\n        privileged: false\n        runAsNonRoot: true\n        readOnlyRootFilesystem: true\n        seccompProfile:\n          type: RuntimeDefault\n`,
  );
  writeFileSync(
    badYaml,
    `kind: Deployment\nmetadata:\n  name: rootpod\nspec:\n  containers:\n    - name: rootpod\n      securityContext:\n        privileged: true\n        runAsNonRoot: false\n`,
  );
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "iac",
        "verify",
        "--file",
        safeTf,
        "--json",
      ])
    ).exitCode,
  ).toBe(0);
  expect(
    (await runCliJson(runner, env.home, env.stateDir, ["iac", "verify", "--file", badTf, "--json"]))
      .exitCode,
  ).toBe(2);
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "iac",
        "verify",
        "--file",
        safeYaml,
        "--json",
      ])
    ).exitCode,
  ).toBe(0);
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "iac",
        "verify",
        "--file",
        badYaml,
        "--json",
      ])
    ).exitCode,
  ).toBe(2);

  const safeSql = join(env.root, "001_expand.sql");
  const badSql = join(env.root, "002_lock.sql");
  writeFileSync(
    safeSql,
    `ALTER TABLE orders ADD COLUMN note TEXT DEFAULT '';\nCREATE INDEX CONCURRENTLY idx_orders_note ON orders(note);\n-- DOWN\nDROP INDEX CONCURRENTLY idx_orders_note;\n`,
  );
  writeFileSync(badSql, `ALTER TABLE orders ADD COLUMN broken TEXT NOT NULL;\n`);
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "migrate",
        "verify",
        "--file",
        safeSql,
        "--phase",
        "expand",
        "--json",
      ])
    ).exitCode,
  ).toBe(0);
  expect(
    (
      await runCliJson(runner, env.home, env.stateDir, [
        "migrate",
        "verify",
        "--file",
        badSql,
        "--phase",
        "expand",
        "--json",
      ])
    ).exitCode,
  ).toBe(2);
}

function writeComplianceEvidence(root: string): string {
  const control = (framework: string, controlId: string) => {
    const evidence = join(root, `${controlId}.txt`);
    writeFileSync(evidence, `evidence for ${controlId}`);
    return { framework, controlId, title: controlId, evidence };
  };
  const path = join(root, "evidence.json");
  const arms = ["swe-holdout"];
  writeFileSync(
    path,
    JSON.stringify({
      organization: "acme",
      releaseTag: "v1.0.0",
      mlRelease: {
        modelId: "router",
        baselineArms: arms,
        candidateArms: arms,
        holdoutContaminationRate: 0,
        pairedWins: 8,
        pairedLosses: 0,
        p99LatencyMs: 700,
        maxP99LatencyMs: 1200,
        costPer1kCents: 16,
        maxCostPer1kCents: 25,
      },
      ledger: {
        entries: [
          { account: "cash", debitCents: 100, creditCents: 0 },
          { account: "payable", debitCents: 0, creditCents: 100 },
        ],
        minAccountBalanceCents: 0,
      },
      controls: [
        control("SOC2", "CC6.1"),
        control("ISO27001", "A.8.25"),
        control("HIPAA", "164.312b"),
      ],
    }),
  );
  return path;
}

async function verifySignedReceiptsOffline(
  runner: BunProcessRunner,
  env: ReturnType<typeof createTestEnv>,
): Promise<void> {
  const receiptPath = join(env.root, "receipt.json");
  const scAttest = await runCliJson(runner, env.home, env.stateDir, [
    "supply-chain",
    "attest",
    "--out",
    receiptPath,
    "--json",
  ]);
  expect(scAttest.exitCode).toBe(0);
  const scVerify = await runCliJson(runner, env.home, env.stateDir, [
    "supply-chain",
    "verify",
    "--receipt",
    receiptPath,
    "--json",
  ]);
  expect(scVerify.exitCode).toBe(0);
  expect(scVerify.data.verified).toBe(true);
  const tamperedReceipt = JSON.parse(readFileSync(receiptPath, "utf8")) as {
    claims: { reachableCriticalOrHighCves: number };
  };
  tamperedReceipt.claims.reachableCriticalOrHighCves = 3;
  writeFileSync(receiptPath, JSON.stringify(tamperedReceipt, null, 2));
  const scTamper = await runCliJson(runner, env.home, env.stateDir, [
    "supply-chain",
    "verify",
    "--receipt",
    receiptPath,
    "--json",
  ]);
  expect(scTamper.exitCode).toBe(2);
  expect(scTamper.data.verified).toBe(false);

  const bundlePath = join(env.root, "bundle.json");
  const cmpBundle = await runCliJson(runner, env.home, env.stateDir, [
    "comply",
    "bundle",
    "--evidence",
    writeComplianceEvidence(env.root),
    "--out",
    bundlePath,
    "--json",
  ]);
  expect(cmpBundle.exitCode).toBe(0);
  const withoutEvidence = await runCliJson(runner, env.home, env.stateDir, [
    "comply",
    "bundle",
    "--json",
  ]);
  expect(withoutEvidence.exitCode).toBe(2);
  const cmpVerify = await runCliJson(runner, env.home, env.stateDir, [
    "comply",
    "verify",
    "--bundle",
    bundlePath,
    "--json",
  ]);
  expect(cmpVerify.exitCode).toBe(0);
  expect(cmpVerify.data.verified).toBe(true);
  const tamperedBundle = JSON.parse(readFileSync(bundlePath, "utf8")) as {
    claims: { financialConservationProved: boolean };
  };
  tamperedBundle.claims.financialConservationProved = false;
  writeFileSync(bundlePath, JSON.stringify(tamperedBundle, null, 2));
  const cmpTamper = await runCliJson(runner, env.home, env.stateDir, [
    "comply",
    "verify",
    "--bundle",
    bundlePath,
    "--json",
  ]);
  expect(cmpTamper.exitCode).toBe(2);
  expect(cmpTamper.data.verified).toBe(false);
}

describe("v16.0/v16.1 Universal Control Plane — non-mocked live E2E proofs (all 6 Enterprise Packs)", () => {
  test("executes ops, data, iac, supply-chain, migrate, and comply live with Z3, SQLite F10 fencing, ELF64, seccomp & WOTS", async () => {
    const testEnv = createTestEnv();
    const runner = new BunProcessRunner();
    try {
      const ops = await runCliJson(runner, testEnv.home, testEnv.stateDir, [
        "ops",
        "demo",
        "--json",
      ]);
      expect(ops.exitCode).toBe(0);
      expect(ops.data.passed).toBe(true);
      expect((ops.data.safeProof as { proved?: boolean })?.proved).toBe(true);
      expect(ops.data.breachCaught).toBe(true);

      const data = await runCliJson(runner, testEnv.home, testEnv.stateDir, [
        "data",
        "demo",
        "--json",
      ]);
      expect(data.exitCode).toBe(0);
      expect(data.data.passed).toBe(true);
      expect(data.data.piiIfcProved).toBe(true);
      expect(data.data.piiLeakCaught).toBe(true);
      expect(data.data.invariantsProved).toBe(true);

      const iac = await runCliJson(runner, testEnv.home, testEnv.stateDir, [
        "iac",
        "demo",
        "--json",
      ]);
      expect(iac.exitCode).toBe(0);
      expect(iac.data.passed).toBe(true);
      expect(iac.data.iacPolicyProved).toBe(true);
      expect(iac.data.hostileIacCaught).toBe(true);
      expect(iac.data.finopsRightSizingProved).toBe(true);

      const sc = await runCliJson(runner, testEnv.home, testEnv.stateDir, [
        "supply-chain",
        "demo",
        "--json",
      ]);
      expect(sc.exitCode).toBe(0);
      expect(sc.data.passed).toBe(true);
      expect(sc.data.elfHardened).toBe(true);
      expect(sc.data.hermeticSandboxProved).toBe(true);
      expect(sc.data.wotsReceiptVerified).toBe(true);
      expect(sc.data.tamperRejected).toBe(true);

      const mig = await runCliJson(runner, testEnv.home, testEnv.stateDir, [
        "migrate",
        "demo",
        "--json",
      ]);
      expect(mig.exitCode).toBe(0);
      expect(mig.data.passed).toBe(true);
      expect(mig.data.dualVersionSqliteOk).toBe(true);
      expect(mig.data.expandContractProved).toBe(true);
      expect(mig.data.unsafeLockCaught).toBe(true);

      const cmp = await runCliJson(runner, testEnv.home, testEnv.stateDir, [
        "comply",
        "demo",
        "--json",
      ]);
      expect(cmp.exitCode).toBe(0);
      expect(cmp.data.passed).toBe(true);
      expect(cmp.data.mlGateApproved).toBe(true);
      expect(cmp.data.silentArmDropBlocked).toBe(true);
      expect(cmp.data.ledgerConservationProved).toBe(true);
      expect(cmp.data.wotsBundleVerified).toBe(true);
      expect(cmp.data.tamperRejected).toBe(true);

      // A demo runs on sample data, so it must not count as a proof on the dashboard.
      const demoCounts = readV16Telemetry(testEnv.home);
      expect(demoCounts.dataPipelinesProved).toBeUndefined();
      expect(demoCounts.opsRemediationsProved).toBeUndefined();
      expect(demoCounts.complianceBundlesSigned).toBeUndefined();
    } finally {
      testEnv.cleanup();
    }
  }, 60_000);

  test("verifies real files (.tf, .yaml, .sql, pipeline.json, flags) and offline WOTS tamper rejection across all 6 packs", async () => {
    const testEnv = createTestEnv();
    const runner = new BunProcessRunner();
    try {
      await verifyOpsAndDataRealFiles(runner, testEnv);
      await verifyIacAndMigrateRealFiles(runner, testEnv);
      await verifySignedReceiptsOffline(runner, testEnv);
      const counts = readV16Telemetry(testEnv.home);
      expect(counts.opsRemediationsProved).toBe(1);
      expect(counts.dataPipelinesProved).toBe(1);
    } finally {
      testEnv.cleanup();
    }
  }, 60_000);
});
