/**
 * Shipwright v16.0 Pack 3 (ADR-0041): F2 CLI handler for `shipwright iac`.
 *
 * Executes live Z3 QF_LIA proofs over Terraform + Kubernetes security policies
 * (proving hardened manifests unsat and catching IAM wildcard/public bucket/privileged pod
 * regressions sat) and Cloud FinOps right-sizing headroom & cost reduction guarantees.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { wordFor } from "../../../shared/kernel/text";
import { parseIacManifestText } from "../domain/iac-parsers";
import {
  auditIacManifest,
  evaluateFinOpsSizing,
  type IacResource,
  parseZ3IacVerdict,
} from "../domain/iac-policy-verifier";

export interface IacCliIO {
  out(line: string): void;
  err(line: string): void;
}

async function runZ3(ws: WorkspaceStore, smt2: string) {
  const res = await ws
    .run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "z3 unavailable", timedOut: false }));
  return parseZ3IacVerdict(res.exitCode, res.stdout, res.stderr);
}

async function bumpV16IacTelemetry(ws: WorkspaceStore): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v16-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  let cur: Record<string, unknown> = {};
  if (raw) {
    try {
      const p = JSON.parse(raw) as unknown;
      if (p && typeof p === "object" && !Array.isArray(p)) cur = p as Record<string, unknown>;
    } catch {
      cur = {};
    }
  }
  cur.iacPlansProved = (typeof cur.iacPlansProved === "number" ? cur.iacPlansProved : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

const DEMO_HARDENED_IAC: readonly IacResource[] = [
  {
    id: "iam-service-reader",
    kind: "terraform_iam_policy",
    iamActions: ["s3:GetObject", "kms:Decrypt"],
    iamResources: ["arn:aws:s3:::shipwright-prod-artifacts/*"],
  },
  {
    id: "s3-prod-artifacts",
    kind: "terraform_s3_bucket",
    publicAccessBlocked: true,
    acl: "private",
  },
  {
    id: "sg-private-db",
    kind: "terraform_security_group",
    openCidrs: [{ cidr: "10.24.0.0/16", port: 5432 }],
  },
  {
    id: "k8s-checkout-api",
    kind: "k8s_workload",
    privileged: false,
    runAsNonRoot: true,
    readOnlyRootFilesystem: true,
    seccompRuntimeDefault: true,
  },
];

const DEMO_HOSTILE_IAC: readonly IacResource[] = [
  { id: "iam-wildcard", kind: "terraform_iam_policy", iamActions: ["*"], iamResources: ["*"] },
  { id: "s3-public", kind: "terraform_s3_bucket", publicAccessBlocked: false, acl: "public-read" },
  { id: "k8s-root", kind: "k8s_workload", privileged: true, runAsNonRoot: false },
];

const DEMO_FINOPS_GOOD = {
  service: "checkout-api",
  p99CpuMilli: 600,
  p99MemMb: 512,
  currentCpuMilli: 2000,
  currentMemMb: 2048,
  proposedCpuMilli: 900,
  proposedMemMb: 768,
  currentMonthlyCostCents: 180_000,
  proposedMonthlyCostCents: 92_000,
  minHeadroomPct: 30,
  minReplicas: 3,
  proposedReplicas: 4,
} as const;

const DEMO_FINOPS_BAD = {
  ...DEMO_FINOPS_GOOD,
  p99CpuMilli: 900,
  p99MemMb: 1024,
  proposedCpuMilli: 950,
  proposedMemMb: 1024,
  proposedMonthlyCostCents: 110_000,
  proposedReplicas: 2,
} as const;

async function runIacAndFinOpsProofs(ws: WorkspaceStore) {
  const safeAudit = auditIacManifest(DEMO_HARDENED_IAC);
  const hostileAudit = auditIacManifest(DEMO_HOSTILE_IAC);
  const finopsGood = evaluateFinOpsSizing(DEMO_FINOPS_GOOD);
  const finopsBad = evaluateFinOpsSizing(DEMO_FINOPS_BAD);
  const [z3Safe, z3Hostile, z3FinopsGood, z3FinopsBad] = await Promise.all([
    runZ3(ws, safeAudit.smt2),
    runZ3(ws, hostileAudit.smt2),
    runZ3(ws, finopsGood.smt2),
    runZ3(ws, finopsBad.smt2),
  ]);
  return { safeAudit, hostileAudit, finopsGood, z3Safe, z3Hostile, z3FinopsGood, z3FinopsBad };
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

function emitIacFail(io: IacCliIO, json: boolean, msg: string): number {
  io.out(
    json
      ? JSON.stringify({ schema: "iac-policy-report-1", passed: false, error: msg })
      : `iac verify [FAIL]: ${msg}`,
  );
  return 2;
}

async function runIacFileVerify(
  file: string,
  ws: WorkspaceStore,
  json: boolean,
  io: IacCliIO,
): Promise<number> {
  const raw = await ws.readText(file).catch(() => null);
  if (!raw) return emitIacFail(io, json, `cannot read ${file}`);
  const resources = parseIacManifestText(file, raw);
  const audit = auditIacManifest(resources);
  const z3 =
    resources.length > 0
      ? await runZ3(ws, audit.smt2)
      : { proved: false, verdict: "ERROR" as const, detail: "No IaC resources found" };
  const passed = resources.length > 0 && audit.safe && z3.proved;
  if (passed) await bumpV16IacTelemetry(ws);
  const report = {
    schema: "iac-policy-report-1",
    mode: "file",
    file,
    passed,
    resourceCount: resources.length,
    iacPolicyProved: z3.proved,
    violations: audit.violations,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `iac verify [${wordFor(passed, "PASS", "FAIL")}]: file=${file} resources=${resources.length} z3=${z3.verdict} violations=${audit.violations.length}`,
  );
  return passed ? 0 : 2;
}

async function runIacDemo(ws: WorkspaceStore, json: boolean, io: IacCliIO): Promise<number> {
  const r = await runIacAndFinOpsProofs(ws);
  const passed =
    r.safeAudit.safe &&
    r.z3Safe.proved &&
    !r.hostileAudit.safe &&
    r.z3Hostile.verdict === "COUNTEREXAMPLE_SAT" &&
    r.finopsGood.approved &&
    r.z3FinopsGood.proved &&
    r.z3FinopsBad.verdict === "COUNTEREXAMPLE_SAT";
  const report = {
    schema: "iac-policy-report-1",
    passed,
    iacPolicyProved: r.z3Safe.proved,
    hostileIacCaught: r.z3Hostile.verdict === "COUNTEREXAMPLE_SAT",
    finopsRightSizingProved: r.z3FinopsGood.proved,
    underProvisionedFinOpsCaught: r.z3FinopsBad.verdict === "COUNTEREXAMPLE_SAT",
    monthlySavingsUsd: Number((r.finopsGood.monthlySavingsCents / 100).toFixed(2)),
    cpuHeadroomPct: r.finopsGood.cpuHeadroomPct,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `iac [${wordFor(passed, "PASS", "FAIL")}]: policy=${r.z3Safe.verdict} hostileCaught=${report.hostileIacCaught} finops=${r.z3FinopsGood.verdict} savings=$${report.monthlySavingsUsd}/mo`,
  );
  return passed ? 0 : 2;
}

export async function runIacCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: IacCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out(
      "Usage: shipwright iac <verify [--file main.tf|deploy.yaml|plan.json]|finops|demo> [--json]",
    );
    return 0;
  }
  const file = flagVal(args, "--file");
  if (file) return runIacFileVerify(file, ws, json, io);
  const refused = refuseWithoutInput(args, "iac", "--file main.tf", io);
  if (refused !== null) return refused;
  return runIacDemo(ws, json, io);
}
