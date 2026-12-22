/**
 * Shipwright v17.0 Pillar 5 (ADR-0042): F2 CLI handler for `shipwright contract`.
 *
 * Runs live Z3 QF_LIA Liskov subtyping and structural wire-compatibility proofs
 * across real OpenAPI JSON, JSON Schema, or Protobuf (.proto) contracts.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { wordFor } from "../../../shared/kernel/text";
import {
  auditContractEvolution,
  parseServiceContractText,
  type ServiceContract,
} from "../domain/contract-prover";

export interface ContractCliIO {
  out(line: string): void;
  err(line: string): void;
}

const DEMO_BASE: ServiceContract = {
  name: "checkout-api-v1",
  format: "ir",
  operations: [
    {
      name: "POST /v1/orders",
      requestFields: [
        { name: "amountCents", type: "integer", required: true, min: 100, max: 100_000 },
        { name: "currency", type: "string", required: true, enumValues: ["USD", "EUR"] },
      ],
      responseFields: [
        { name: "orderId", type: "string", required: true },
        { name: "feeBps", type: "integer", required: true, min: 0, max: 500 },
      ],
    },
  ],
};

const DEMO_SAFE_HEAD: ServiceContract = {
  name: "checkout-api-v2-safe",
  format: "ir",
  operations: [
    {
      name: "POST /v1/orders",
      requestFields: [
        { name: "amountCents", type: "integer", required: true, min: 50, max: 250_000 },
        { name: "currency", type: "string", required: true, enumValues: ["USD", "EUR", "GBP"] },
        { name: "promo", type: "string", required: false },
      ],
      responseFields: [
        { name: "orderId", type: "string", required: true },
        { name: "feeBps", type: "integer", required: true, min: 0, max: 300 },
      ],
    },
  ],
};

const DEMO_BREAKING_HEAD: ServiceContract = {
  name: "checkout-api-v2-breaking",
  format: "ir",
  operations: [
    {
      name: "POST /v1/orders",
      requestFields: [
        { name: "amountCents", type: "integer", required: true, min: 500, max: 50_000 },
        { name: "currency", type: "string", required: true, enumValues: ["USD"] },
      ],
      responseFields: [
        { name: "orderId", type: "string", required: true },
        { name: "feeBps", type: "integer", required: true, min: 0, max: 900 },
      ],
    },
  ],
};

async function bumpV17ContractTelemetry(ws: WorkspaceStore): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v17-telemetry.json`;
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
  cur.contractsProved = (typeof cur.contractsProved === "number" ? cur.contractsProved : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function runZ3Verdict(ws: WorkspaceStore, smt2: string) {
  const r = await ws
    .run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "z3 unavailable", timedOut: false }));
  const first = r.stdout.trim().split("\n")[0]?.trim() ?? "";
  if (first === "unsat") return { proved: true, verdict: "PROVED_UNSAT" as const };
  if (first === "sat") return { proved: false, verdict: "COUNTEREXAMPLE_SAT" as const };
  return { proved: false, verdict: "ERROR" as const };
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  const val = idx >= 0 ? args[idx + 1] : undefined;
  return val && !val.startsWith("--") ? val : undefined;
}

function emitContractFail(io: ContractCliIO, json: boolean, msg: string): number {
  io.out(
    json
      ? JSON.stringify({ schema: "contract-prover-report-1", passed: false, error: msg })
      : `contract [FAIL]: ${msg}`,
  );
  return 2;
}

function safeAuditContract(base: ServiceContract, head: ServiceContract) {
  try {
    return { ok: true as const, audit: auditContractEvolution(base, head) };
  } catch (e) {
    return { ok: false as const, err: `contract audit error: ${String(e)}` };
  }
}

const countFields = (c: ServiceContract): number =>
  c.operations.reduce((n, o) => n + o.requestFields.length + o.responseFields.length, 0);

async function runContractFiles(
  baseFile: string,
  headFile: string,
  ws: WorkspaceStore,
  json: boolean,
  io: ContractCliIO,
): Promise<number> {
  const [rawBase, rawHead] = await Promise.all([
    ws.readText(baseFile).catch(() => null),
    ws.readText(headFile).catch(() => null),
  ]);
  if (!rawBase || !rawHead) return emitContractFail(io, json, "cannot read --base or --head file");
  const base = parseServiceContractText(baseFile, rawBase);
  const head = parseServiceContractText(headFile, rawHead);
  if (!base || !head || countFields(base) === 0) {
    return emitContractFail(io, json, "invalid syntax or no fields, so nothing was compared");
  }
  const audited = safeAuditContract(base, head);
  if (!audited.ok) return emitContractFail(io, json, audited.err);
  const { audit } = audited;
  const z3 = await runZ3Verdict(ws, audit.smt2);
  const passed = audit.structurallyCompatible && z3.proved;
  if (passed) await bumpV17ContractTelemetry(ws);
  const report = {
    schema: "contract-prover-report-1",
    mode: "file",
    baseFile,
    headFile,
    passed,
    structurallyCompatible: audit.structurallyCompatible,
    liskovSubtypingProved: z3.proved,
    violations: audit.violations,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `contract verify [${wordFor(passed, "PASS", "FAIL")}]: structural=${audit.structurallyCompatible} liskov=${z3.verdict} violations=${audit.violations.length}`,
  );
  return passed ? 0 : 2;
}

async function runContractDemo(
  ws: WorkspaceStore,
  json: boolean,
  io: ContractCliIO,
): Promise<number> {
  const safeAudit = auditContractEvolution(DEMO_BASE, DEMO_SAFE_HEAD);
  const breakAudit = auditContractEvolution(DEMO_BASE, DEMO_BREAKING_HEAD);
  const [z3Safe, z3Break] = await Promise.all([
    runZ3Verdict(ws, safeAudit.smt2),
    runZ3Verdict(ws, breakAudit.smt2),
  ]);
  const breakingCaught =
    !breakAudit.structurallyCompatible && z3Break.verdict === "COUNTEREXAMPLE_SAT";
  const passed = safeAudit.structurallyCompatible && z3Safe.proved && breakingCaught;
  const report = {
    schema: "contract-prover-report-1",
    passed,
    safeEvolutionProved: safeAudit.structurallyCompatible && z3Safe.proved,
    breakingChangeCaught: breakingCaught,
    breakingViolationsCount: breakAudit.violations.length,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `contract [${wordFor(passed, "PASS", "FAIL")}]: safe=${z3Safe.verdict} breakingCaught=${breakingCaught}`,
  );
  return passed ? 0 : 2;
}

export async function runContractCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ContractCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out("Usage: shipwright contract <verify --base old --head new | demo> [--json]");
    return 0;
  }
  const sub = args.find((a) => !a.startsWith("-"));
  if (sub === "verify" || args.includes("--base") || args.includes("--head")) {
    const baseFile = flagVal(args, "--base");
    const headFile = flagVal(args, "--head");
    if (!baseFile || !headFile) {
      return emitContractFail(io, json, "verify requires both --base <old> and --head <new>");
    }
    return runContractFiles(baseFile, headFile, ws, json, io);
  }
  if (sub && sub !== "demo") {
    return emitContractFail(io, json, `unknown subcommand '${sub}'`);
  }
  const refused = refuseWithoutInput(args, "contract", "--base and --head", io);
  if (refused !== null) return refused;
  return runContractDemo(ws, json, io);
}
