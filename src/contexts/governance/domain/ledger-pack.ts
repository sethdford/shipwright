/**
 * Moonshot 17 (ADR-0073): Verified Financial & Billing Ledger Control Plane Pack.
 *
 * Uses BigInt + Number.isSafeInteger for exact minor-unit accounting (preventing 2^53
 * precision loss & Math.trunc hiding fractional imbalances), canonicalizes legs for
 * idempotent replay without double-counting volume, and normalizes SOX actor IDs.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";

export interface LedgerLeg {
  readonly account: string;
  readonly side: "debit" | "credit";
  readonly amountCents: number;
}

export interface LedgerTransaction {
  readonly txId: string;
  readonly idempotencyKey: string;
  readonly preparerId: string;
  readonly approverId?: string;
  readonly legs: readonly LedgerLeg[];
}

export interface LedgerPolicy {
  readonly dualControlThresholdCents: number;
  readonly requireIntegerCents: boolean;
}

export interface LedgerAuditReport {
  readonly schema: "financial-ledger-pack-v1";
  readonly passed: boolean;
  readonly transactionsChecked: number;
  readonly totalVolumeCents: number;
  readonly violations: readonly string[];
  readonly conservationSmt2: string;
  readonly auditDigest: string;
}

function canonicalLegs(legs: readonly LedgerLeg[]): string {
  const sorted = [...legs]
    .map((l) => [l.account.trim(), l.side, l.amountCents])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return JSON.stringify(sorted);
}

function buildLedgerConservationSmt2(
  txs: readonly LedgerTransaction[],
  hasInvalidAmounts: boolean,
): string {
  const lines = [
    "; Moonshot 17: Double-Entry Financial Conservation Proof (UNSAT => sum(debits) == sum(credits))",
    "(set-logic QF_LIA)",
  ];
  if (hasInvalidAmounts) {
    lines.push("(assert true)", "(check-sat)");
    return lines.join("\n");
  }
  const imbalances: string[] = [];
  for (let i = 0; i < txs.length; i++) {
    const tx = txs[i];
    if (!tx) continue;
    const debits = tx.legs
      .filter((l) => l.side === "debit")
      .map((l) => BigInt(l.amountCents).toString(10));
    const credits = tx.legs
      .filter((l) => l.side === "credit")
      .map((l) => BigInt(l.amountCents).toString(10));
    const dSum = debits.length > 1 ? `(+ ${debits.join(" ")})` : (debits[0] ?? "0");
    const cSum = credits.length > 1 ? `(+ ${credits.join(" ")})` : (credits[0] ?? "0");
    lines.push(`(define-fun debit_${i} () Int ${dSum})`);
    lines.push(`(define-fun credit_${i} () Int ${cSum})`);
    imbalances.push(`(distinct debit_${i} credit_${i})`);
  }
  lines.push(imbalances.length > 0 ? `(assert (or ${imbalances.join(" ")}))` : "(assert false)");
  lines.push("(check-sat)");
  return lines.join("\n");
}

function checkSoxDualControl(
  tx: LedgerTransaction,
  debits: bigint,
  threshold: bigint,
  violations: string[],
): void {
  if (debits < threshold) return;
  const prep = tx.preparerId.trim().toLowerCase();
  const appr = (tx.approverId ?? "").trim().toLowerCase();
  if (!appr) {
    violations.push(
      `${tx.txId}: amount ${debits.toString()}c >= threshold requires independent approver`,
    );
  } else if (appr === prep) {
    violations.push(
      `${tx.txId}: SOX segregation-of-duties violated (preparer === approver "${prep}")`,
    );
  }
}

function auditSingleTx(
  tx: LedgerTransaction,
  threshold: bigint,
  seenIdem: Map<string, string>,
  violations: string[],
): { volume: bigint; invalidAmount: boolean } {
  if (tx.legs.length < 2) violations.push(`${tx.txId}: double-entry requires at least 2 legs`);
  let debits = 0n;
  let credits = 0n;
  let invalidAmount = false;
  for (const leg of tx.legs) {
    if (!Number.isSafeInteger(leg.amountCents) || leg.amountCents <= 0) {
      invalidAmount = true;
      violations.push(
        `${tx.txId}: leg ${leg.account} amount must be a positive safe integer in cents`,
      );
      continue;
    }
    const amt = BigInt(leg.amountCents);
    if (leg.side === "debit") debits += amt;
    else credits += amt;
  }
  if (!invalidAmount && debits !== credits) {
    violations.push(
      `${tx.txId}: double-entry imbalance debits=${debits.toString()} != credits=${credits.toString()}`,
    );
  }
  const canon = canonicalLegs(tx.legs);
  const prev = seenIdem.get(tx.idempotencyKey);
  const isExactReplay = prev === canon;
  if (prev && !isExactReplay) {
    violations.push(
      `${tx.txId}: idempotencyKey "${tx.idempotencyKey}" reused with conflicting payload`,
    );
  }
  seenIdem.set(tx.idempotencyKey, canon);
  checkSoxDualControl(tx, debits, threshold, violations);
  return { volume: isExactReplay ? 0n : debits, invalidAmount };
}

export function verifyFinancialLedgerBatch(
  txs: readonly LedgerTransaction[],
  policy: LedgerPolicy,
): LedgerAuditReport {
  const violations: string[] = [];
  if (txs.length === 0) violations.push("Ledger batch cannot be empty");
  const validThresh =
    Number.isSafeInteger(policy.dualControlThresholdCents) && policy.dualControlThresholdCents >= 0;
  if (!validThresh)
    violations.push("policy.dualControlThresholdCents must be a non-negative safe integer");
  const threshold = validThresh ? BigInt(policy.dualControlThresholdCents) : 0n;
  const seenIdem = new Map<string, string>();
  let totalVolume = 0n;
  let hasInvalidAmounts = false;
  for (const tx of txs) {
    const res = auditSingleTx(tx, threshold, seenIdem, violations);
    totalVolume += res.volume;
    if (res.invalidAmount) hasInvalidAmounts = true;
  }
  const conservationSmt2 = buildLedgerConservationSmt2(txs, hasInvalidAmounts);
  const passed = violations.length === 0;
  return {
    schema: "financial-ledger-pack-v1",
    passed,
    transactionsChecked: txs.length,
    totalVolumeCents: Number(totalVolume),
    violations,
    conservationSmt2,
    auditDigest: sha256Hex(
      JSON.stringify([passed, txs.length, totalVolume.toString(), violations]),
    ),
  };
}
