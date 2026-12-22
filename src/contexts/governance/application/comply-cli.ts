/**
 * Shipwright v16.0 Pack 6 (ADR-0041): F2 CLI handler for `shipwright comply`.
 *
 * Proves ML/LLM release governance (Honesty Lock zero silent arm drops + paired sign-test
 * superiority), runs live Z3 financial double-entry conservation-of-value proofs (proving
 * balanced ledger unsat and catching unbalanced ledger sat). `bundle --evidence` seals a bundle
 * over the operator's own evidence files; `demo` uses sample data and never writes a bundle.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { wordFor } from "../../../shared/kernel/text";
import { complianceSha256Hex } from "../domain/compliance-wots";
import {
  compileLedgerConservationSmt,
  evaluateMlReleaseGate,
  parseZ3ComplianceVerdict,
  signComplianceBundle,
  verifyComplianceBundle,
} from "../domain/mlops-compliance";
import { buildEvidenceBundle, checkSealedBundle } from "./comply-evidence";

export interface ComplyCliIO {
  out(line: string): void;
  err(line: string): void;
}

async function runZ3(ws: WorkspaceStore, smt2: string) {
  const res = await ws
    .run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "z3 unavailable", timedOut: false }));
  return parseZ3ComplianceVerdict(res.exitCode, res.stdout, res.stderr);
}

async function bumpV16ComplianceTelemetry(ws: WorkspaceStore): Promise<void> {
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
  cur.complianceBundlesSigned =
    (typeof cur.complianceBundlesSigned === "number" ? cur.complianceBundlesSigned : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

const DEMO_ML_CLEAN = {
  modelId: "shipwright-router-v16",
  baselineArms: ["swe-holdout", "security-redteam", "data-ifc"],
  candidateArms: ["swe-holdout", "security-redteam", "data-ifc"],
  holdoutContaminationRate: 0,
  pairedWins: 8,
  pairedLosses: 0,
  p99LatencyMs: 740,
  maxP99LatencyMs: 1200,
  costPer1kCents: 16,
  maxCostPer1kCents: 25,
} as const;

const DEMO_ML_DROP = {
  ...DEMO_ML_CLEAN,
  modelId: "shipwright-router-drop-arm",
  baselineArms: ["swe-holdout", "security-redteam"],
  candidateArms: ["swe-holdout"],
} as const;

const DEMO_CONTROLS = [
  {
    framework: "SOC2" as const,
    controlId: "CC6.1",
    title: "F10 Lease Fencing & Access Control",
    passed: true,
    evidenceDigest: complianceSha256Hex("soc2-cc6.1"),
  },
  {
    framework: "SOC2" as const,
    controlId: "CC8.1",
    title: "Change Management Formal Proofs",
    passed: true,
    evidenceDigest: complianceSha256Hex("soc2-cc8.1"),
  },
  {
    framework: "ISO27001" as const,
    controlId: "A.8.25",
    title: "Secure Development Lifecycle",
    passed: true,
    evidenceDigest: complianceSha256Hex("iso-a8.25"),
  },
  {
    framework: "HIPAA" as const,
    controlId: "164.312(b)",
    title: "Tamper-Evident WOTS Audit Controls",
    passed: true,
    evidenceDigest: complianceSha256Hex("hipaa-164.312b"),
  },
];

async function runComplyChecks(ws: WorkspaceStore) {
  const mlClean = evaluateMlReleaseGate(DEMO_ML_CLEAN);
  const mlDropArm = evaluateMlReleaseGate(DEMO_ML_DROP);
  const balancedSmt = compileLedgerConservationSmt(
    [
      { account: "clearing_cash", debitCents: 125_000, creditCents: 0 },
      { account: "merchant_payable", debitCents: 0, creditCents: 120_000 },
      { account: "platform_fee_rev", debitCents: 0, creditCents: 5_000 },
    ],
    25_000,
  );
  const unbalancedSmt = compileLedgerConservationSmt(
    [
      { account: "clearing_cash", debitCents: 125_000, creditCents: 0 },
      { account: "merchant_payable", debitCents: 0, creditCents: 124_000 },
    ],
    25_000,
  );
  const [z3Balanced, z3Unbalanced] = await Promise.all([
    runZ3(ws, balancedSmt),
    runZ3(ws, unbalancedSmt),
  ]);
  return { mlClean, mlDropArm, z3Balanced, z3Unbalanced };
}

function signAndVerifyBundle(mlGatePassed: boolean, financialConservationProved: boolean) {
  const bundle = signComplianceBundle(
    {
      organization: "shipwright-control-plane",
      releaseTag: "v16.0.0",
      mlGatePassed,
      financialConservationProved,
      controls: DEMO_CONTROLS,
    },
    "sw-comply-v16",
  );
  const verified = verifyComplianceBundle(bundle);
  const tamperRejected = !verifyComplianceBundle({
    ...bundle,
    claims: { ...bundle.claims, financialConservationProved: false },
  }).verified;
  return { bundle, verified: verified.verified, tamperRejected };
}

async function evaluateCompliance(ws: WorkspaceStore) {
  const { mlClean, mlDropArm, z3Balanced, z3Unbalanced } = await runComplyChecks(ws);
  const { bundle, verified, tamperRejected } = signAndVerifyBundle(
    mlClean.approved,
    z3Balanced.proved,
  );
  const unbalancedCaught = z3Unbalanced.verdict === "COUNTEREXAMPLE_SAT";
  const passed =
    mlClean.approved &&
    !mlDropArm.approved &&
    z3Balanced.proved &&
    unbalancedCaught &&
    verified &&
    tamperRejected;
  return {
    passed,
    z3Balanced,
    report: {
      schema: "compliance-bundle-report-1",
      passed,
      sampleData: true,
      mlGateApproved: mlClean.approved,
      silentArmDropBlocked: !mlDropArm.approved,
      ledgerConservationProved: z3Balanced.proved,
      unbalancedLedgerCaught: unbalancedCaught,
      controlsVerified: bundle.claims.controls.length,
      wotsBundleVerified: verified,
      tamperRejected,
      canonicalDigest: bundle.canonicalDigest,
    },
  };
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

function emitComplyVerifyFail(io: ComplyCliIO, json: boolean, msg: string): number {
  io.out(
    json
      ? JSON.stringify({ schema: "compliance-verify-1", verified: false, violations: [msg] })
      : `comply verify [FAIL]: ${msg}`,
  );
  return 2;
}

async function verifyComplianceBundleFile(
  bundlePath: string,
  ws: WorkspaceStore,
  json: boolean,
  io: ComplyCliIO,
): Promise<number> {
  const raw = await ws.readText(bundlePath).catch(() => null);
  if (!raw) return emitComplyVerifyFail(io, json, `cannot read ${bundlePath}`);
  try {
    const parsed = JSON.parse(raw) as Parameters<typeof verifyComplianceBundle>[0];
    const res = await checkSealedBundle(parsed, ws);
    io.out(
      json
        ? JSON.stringify({ schema: "compliance-verify-1", bundlePath, ...res }, null, 2)
        : `comply verify [${wordFor(res.verified, "PASS", "FAIL")}]: ${res.reason}`,
    );
    return res.verified ? 0 : 2;
  } catch {
    return emitComplyVerifyFail(io, json, "Invalid JSON");
  }
}

async function writeEvidenceBundle(
  args: readonly string[],
  ws: WorkspaceStore,
  json: boolean,
  io: ComplyCliIO,
): Promise<number> {
  const evidence = flagVal(args, "--evidence");
  const built = evidence
    ? await buildEvidenceBundle(evidence, ws, (smt2) => runZ3(ws, smt2))
    : {
        ok: false as const,
        violations: ["--evidence <file.json> is required: a bundle needs your own evidence."],
      };
  if (!built.ok) {
    const { violations } = built;
    const out = { schema: "compliance-bundle-1", passed: false, violations };
    io.out(json ? JSON.stringify(out, null, 2) : `comply bundle [FAIL]: ${violations.join("; ")}`);
    return 2;
  }
  const bundlePath = flagVal(args, "--out") ?? `${ws.home}/.shipwright/v16-compliance-bundle.json`;
  await ws.writeText(bundlePath, `${JSON.stringify(built.bundle, null, 2)}\n`);
  await bumpV16ComplianceTelemetry(ws);
  const { claims, canonicalDigest } = built.bundle;
  const out = { schema: "compliance-bundle-1", passed: true, bundlePath, canonicalDigest };
  io.out(
    json
      ? JSON.stringify({ ...out, controls: claims.controls.length }, null, 2)
      : `comply bundle [PASS]: ${claims.controls.length} control(s) sealed in ${bundlePath}`,
  );
  return 0;
}

export async function runComplyCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ComplyCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out(
      "Usage: shipwright comply <verify --bundle file.json | bundle --evidence evidence.json [--out file.json] | demo> [--json]",
    );
    return 0;
  }
  const bundleFile = flagVal(args, "--bundle");
  if (bundleFile) return verifyComplianceBundleFile(bundleFile, ws, json, io);
  if (args[0] === "bundle") return writeEvidenceBundle(args, ws, json, io);
  const refused = refuseWithoutInput(args, "comply", "--bundle file.json", io);
  if (refused !== null) return refused;
  const { passed, z3Balanced, report } = await evaluateCompliance(ws);
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `comply sample data [${wordFor(passed, "PASS", "FAIL")}]: mlGate=${report.mlGateApproved} armDropBlocked=${report.silentArmDropBlocked} ledger=${z3Balanced.verdict} controls=${report.controlsVerified} wots=${report.wotsBundleVerified}`,
  );
  return passed ? 0 : 2;
}
