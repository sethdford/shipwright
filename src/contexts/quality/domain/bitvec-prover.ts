/**
 * Shipwright v14.0 Pillar 3 (ADR-0039): Pure F1 Bit-Exact `QF_BV` Machine-Word Prover
 * & Independent Bit-Blasted LRAT UNSAT Certificate Synthesizer.
 *
 * Bridges high-level specs down to exact fixed-width hardware semantics (`u32`/`i32`/`u64`):
 * catches two's-complement wraparound, unsigned underflow, shift-width UB, and 64->32
 * truncation bugs that unbounded `QF_LIA` arithmetic cannot see.
 */
import { type CnfClause, type LratStep, verifyLratCertificate } from "./dual-kernel-lrat";

export type BitVecPresetId = "u32-add" | "i32-add" | "u32-sub" | "trunc64" | "shift32";

export interface BitVecObligation {
  readonly id: BitVecPresetId;
  readonly title: string;
  readonly widthBits: 32 | 64;
  readonly guarded: boolean;
  readonly smt2: string;
}

export interface BitVecZ3Verdict {
  readonly id: BitVecPresetId;
  readonly guarded: boolean;
  readonly status: "PROVED_UNSAT" | "COUNTEREXAMPLE_SAT" | "ERROR";
  readonly model?: string;
  readonly reason: string;
}

export interface BitBlastLratBundle {
  readonly schema: "bitblast-lrat-1";
  readonly property: string;
  readonly clauses: readonly CnfClause[];
  readonly proof: readonly LratStep[];
  readonly verified: boolean;
  readonly stepsChecked: number;
  readonly reason: string;
}

export const ALL_BITVEC_PRESETS: readonly BitVecPresetId[] = [
  "u32-add",
  "i32-add",
  "u32-sub",
  "trunc64",
  "shift32",
];

function maybeGetModel(guarded: boolean): string {
  return guarded ? "; expected unsat (no get-model)" : "(get-model)";
}

function buildU32AddSmt(guarded: boolean): string {
  const guard = guarded ? "(assert (bvule a (bvsub #xffffffff b)))" : "; unguarded";
  return [
    "(set-logic QF_BV)",
    "(declare-const a (_ BitVec 32))",
    "(declare-const b (_ BitVec 32))",
    guard,
    "(assert (bvult (bvadd a b) a))",
    "(check-sat)",
    maybeGetModel(guarded),
  ].join("\n");
}

function buildI32AddSmt(guarded: boolean): string {
  // #10: Checks BOTH positive signed overflow (INT32_MAX+1) AND negative signed underflow (INT32_MIN-1)
  const guard = guarded
    ? [
        "(assert (=> (and (bvsge a #x00000000) (bvsge b #x00000000)) (bvsle a (bvsub #x7fffffff b))))",
        "(assert (=> (and (bvslt a #x00000000) (bvslt b #x00000000)) (bvsge a (bvsub #x80000000 b))))",
      ].join("\n")
    : "; unguarded";
  return [
    "(set-logic QF_BV)",
    "(declare-const a (_ BitVec 32))",
    "(declare-const b (_ BitVec 32))",
    guard,
    "(assert (or (and (bvsge a #x00000000) (bvsge b #x00000000) (bvslt (bvadd a b) #x00000000)) (and (bvslt a #x00000000) (bvslt b #x00000000) (bvsge (bvadd a b) #x00000000))))",
    "(check-sat)",
    maybeGetModel(guarded),
  ].join("\n");
}

function buildU32SubSmt(guarded: boolean): string {
  const guard = guarded ? "(assert (bvuge a b))" : "; unguarded";
  return [
    "(set-logic QF_BV)",
    "(declare-const a (_ BitVec 32))",
    "(declare-const b (_ BitVec 32))",
    guard,
    "(assert (bvugt (bvsub a b) a))",
    "(check-sat)",
    maybeGetModel(guarded),
  ].join("\n");
}

function buildTrunc64Smt(guarded: boolean): string {
  const guard = guarded ? "(assert (bvule x #x00000000ffffffff))" : "; unguarded";
  return [
    "(set-logic QF_BV)",
    "(declare-const x (_ BitVec 64))",
    guard,
    "(assert (not (= ((_ zero_extend 32) ((_ extract 31 0) x)) x)))",
    "(check-sat)",
    maybeGetModel(guarded),
  ].join("\n");
}

function buildShift32Smt(guarded: boolean): string {
  const shiftExpr = guarded ? "(bvand s #x0000001f)" : "s";
  return [
    "(set-logic QF_BV)",
    "(declare-const s (_ BitVec 32))",
    `(assert (bvuge ${shiftExpr} #x00000020))`,
    "(check-sat)",
    maybeGetModel(guarded),
  ].join("\n");
}

const BITVEC_META: Record<
  BitVecPresetId,
  { readonly title: string; readonly widthBits: 32 | 64; readonly build: (g: boolean) => string }
> = {
  "u32-add": { title: "u32 addition overflow safety", widthBits: 32, build: buildU32AddSmt },
  "i32-add": {
    title: "i32 signed two's-complement overflow/underflow safety",
    widthBits: 32,
    build: buildI32AddSmt,
  },
  "u32-sub": {
    title: "u32 unsigned subtraction underflow safety",
    widthBits: 32,
    build: buildU32SubSmt,
  },
  trunc64: {
    title: "u64 -> u32 narrowing truncation safety",
    widthBits: 64,
    build: buildTrunc64Smt,
  },
  shift32: {
    title: "32-bit shift-amount UB guard (s & 0x1f < 32)",
    widthBits: 32,
    build: buildShift32Smt,
  },
};

/** Compiles a machine-word safety preset into a `QF_BV` SMT-LIB2 obligation. */
export function buildBitVecObligation(id: BitVecPresetId, guarded: boolean): BitVecObligation {
  const m = BITVEC_META[id];
  return { id, title: m.title, widthBits: m.widthBits, guarded, smt2: m.build(guarded) };
}

/** Strict fail-closed parser for Z3 `QF_BV` output (#9: requires exitCode===0 and zero stdout/stderr errors). */
export function parseZ3BitVecOutput(
  id: BitVecPresetId,
  guarded: boolean,
  stdout: string,
  stderr: string,
  exitCode: number,
): BitVecZ3Verdict {
  const combined = `${stdout}\n${stderr}`;
  if (exitCode !== 0 || /\(error\b/i.test(combined)) {
    return {
      id,
      guarded,
      status: "ERROR",
      reason: `Z3 QF_BV error (exit ${exitCode}): ${(stderr || stdout).trim().slice(0, 200)}`,
    };
  }
  const firstLine = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (firstLine === "unsat") {
    return { id, guarded, status: "PROVED_UNSAT", reason: `Z3 QF_BV proved ${id} safe (unsat).` };
  }
  if (firstLine === "sat") {
    return {
      id,
      guarded,
      status: "COUNTEREXAMPLE_SAT",
      model: stdout.slice(0, 400).trim(),
      reason: `Z3 QF_BV found bit-exact counterexample for ${id}.`,
    };
  }
  return {
    id,
    guarded,
    status: "ERROR",
    reason: `Unexpected Z3 QF_BV output: ${firstLine ?? "empty"}`,
  };
}

function buildUpperBitsCnf(upperBits: number) {
  const clauses: CnfClause[] = [];
  const outVars: number[] = [];
  const maskIds: number[] = [];
  const andIds: number[] = [];
  let nextId = 1;
  for (let i = 0; i < upperBits; i++) {
    const maskVar = 1 + i * 2;
    const outVar = 2 + i * 2;
    outVars.push(outVar);
    maskIds.push(nextId);
    clauses.push({ id: nextId++, literals: [-maskVar] });
    andIds.push(nextId);
    clauses.push({ id: nextId++, literals: [-outVar, maskVar] });
  }
  const ubVar = 1 + upperBits * 2;
  const orClauseId = nextId++;
  clauses.push({ id: orClauseId, literals: [-ubVar, ...outVars] });
  const triggerClauseId = nextId++;
  clauses.push({ id: triggerClauseId, literals: [ubVar] });
  return { clauses, outVars, maskIds, andIds, orClauseId, triggerClauseId, nextId };
}

/**
 * #10: Programmatically bit-blasts ALL 27 upper bits (`5..31`) of the 32-bit hardware invariant
 * `(s & 0x1f) < 32` into Tseitin CNF clauses and synthesizes a complete 28-step RUP LRAT UNSAT
 * proof certificate independently verified by `verifyLratCertificate` (zero trust in Z3!).
 */
export function synthesizeBitBlastLratProof(): BitBlastLratBundle {
  const upperBits = 27;
  const cnf = buildUpperBitsCnf(upperBits);
  const proof: LratStep[] = [];
  let stepId = cnf.nextId;
  const derivedNegOutIds: number[] = [];
  for (let i = 0; i < upperBits; i++) {
    derivedNegOutIds.push(stepId);
    proof.push({
      id: stepId++,
      kind: "add",
      literals: [-(cnf.outVars[i] ?? 0)],
      hints: [cnf.maskIds[i] ?? 0, cnf.andIds[i] ?? 0],
    });
  }
  proof.push({
    id: stepId,
    kind: "add",
    literals: [],
    hints: [cnf.triggerClauseId, ...derivedNegOutIds, cnf.orClauseId],
  });
  const check = verifyLratCertificate(cnf.clauses, proof);
  return {
    schema: "bitblast-lrat-1",
    property:
      "shift32_mask_0x1f_all_27_upper_bits_zero (bits 5..31 Tseitin CNF + 28-step RUP LRAT)",
    clauses: cnf.clauses,
    proof,
    verified: check.verified,
    stepsChecked: check.stepsChecked,
    reason: check.reason,
  };
}
