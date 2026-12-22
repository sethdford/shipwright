/**
 * Builds a compliance bundle from evidence files the operator names (ADR-0044). Shipwright hashes each
 * file and seals the result. It does not judge whether a file satisfies its control: the operator does.
 */
import { z } from "zod";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { checkReceiptSeal, withSealCheck } from "../../../shared/kernel/receipt-seal";
import { complianceSha256Hex } from "../domain/compliance-wots";
import {
  type ComplianceControlEvidence,
  compileLedgerConservationSmt,
  computeComplianceDigest,
  evaluateMlReleaseGate,
  type SignedComplianceBundle,
  signComplianceBundle,
  verifyComplianceBundle,
} from "../domain/mlops-compliance";

const EvidenceFile = z.strictObject({
  organization: z.string().min(1),
  releaseTag: z.string().min(1),
  mlRelease: z.strictObject({
    modelId: z.string().min(1),
    baselineArms: z.array(z.string()),
    candidateArms: z.array(z.string()),
    holdoutContaminationRate: z.number(),
    pairedWins: z.number().int().min(0),
    pairedLosses: z.number().int().min(0),
    p99LatencyMs: z.number(),
    maxP99LatencyMs: z.number(),
    costPer1kCents: z.number(),
    maxCostPer1kCents: z.number(),
  }),
  ledger: z.strictObject({
    entries: z.array(
      z.strictObject({ account: z.string(), debitCents: z.int(), creditCents: z.int() }),
    ),
    minAccountBalanceCents: z.int(),
  }),
  controls: z.array(
    z.strictObject({
      framework: z.enum(["SOC2", "ISO27001", "HIPAA"]),
      controlId: z.string().min(1),
      title: z.string().min(1),
      /** Path of the evidence file, relative to the working directory. */
      evidence: z.string().min(1),
    }),
  ),
});

type ProveLedger = (smt2: string) => Promise<{ readonly proved: boolean }>;

const sealDigest = (b: SignedComplianceBundle): string =>
  complianceSha256Hex(`${computeComplianceDigest(b.claims)}|${b.issuedAt}`);

export async function checkSealedBundle(bundle: SignedComplianceBundle, ws: WorkspaceStore) {
  const integrity = verifyComplianceBundle(bundle);
  const digest = integrity.verified ? sealDigest(bundle) : "";
  return withSealCheck(
    integrity,
    await checkReceiptSeal(ws.receiptKeys, "compliance", digest, bundle?.seal),
  );
}

async function hashControls(
  controls: z.infer<typeof EvidenceFile>["controls"],
  ws: WorkspaceStore,
): Promise<readonly ComplianceControlEvidence[]> {
  return Promise.all(
    controls.map(async ({ evidence, ...control }) => {
      const text = await ws.readText(evidence).catch(() => null);
      return {
        ...control,
        passed: Boolean(text?.trim()),
        evidenceDigest: text ? complianceSha256Hex(text) : "",
      };
    }),
  );
}

export async function buildEvidenceBundle(
  path: string,
  ws: WorkspaceStore,
  proveLedger: ProveLedger,
): Promise<
  | { readonly ok: true; readonly bundle: SignedComplianceBundle }
  | { readonly ok: false; readonly violations: readonly string[] }
> {
  if (!ws.receiptKeys) return { ok: false, violations: ["No receipt keyring is available."] };
  const raw = await ws.readText(path).catch(() => null);
  if (raw === null) return { ok: false, violations: [`Cannot read evidence file: ${path}`] };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, violations: [`Evidence file is not JSON: ${path}`] };
  }
  const parsed = EvidenceFile.safeParse(json);
  if (!parsed.success) return { ok: false, violations: [z.prettifyError(parsed.error)] };
  const e = parsed.data;
  const ledger = compileLedgerConservationSmt(e.ledger.entries, e.ledger.minAccountBalanceCents);
  const unsealed = signComplianceBundle(
    {
      organization: e.organization,
      releaseTag: e.releaseTag,
      mlGatePassed: evaluateMlReleaseGate(e.mlRelease).approved,
      financialConservationProved: (await proveLedger(ledger)).proved,
      controls: await hashControls(e.controls, ws),
    },
    ws.receiptKeys.randomHex(32),
  );
  const integrity = verifyComplianceBundle(unsealed);
  if (!integrity.verified) return { ok: false, violations: integrity.violations };
  const seal = await ws.receiptKeys.seal("compliance", sealDigest(unsealed));
  return { ok: true, bundle: { ...unsealed, seal } };
}
