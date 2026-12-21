/**
 * Shipwright v14.0 Pillar 4 (ADR-0039): Pure F1 ELF64 & x86-64 Machine-Code Verifier
 * policy & strict JSON verdict parsers.
 */

export interface BinarySelfTestVerdict {
  readonly verifier: string;
  readonly zeroExternalCrates: boolean;
  readonly sha256Kat: string;
  readonly total: number;
  readonly tp: number;
  readonly tn: number;
  readonly fp: number;
  readonly fn: number;
  readonly passed: boolean;
}

export interface Elf64AuditVerdict {
  readonly schema: "elf64-verify-1";
  readonly passed: boolean;
  readonly arch: string;
  readonly pie: boolean;
  readonly nxStack: boolean;
  readonly wxClean: boolean;
  readonly fullRelro: boolean;
  readonly hasRpath: boolean;
  readonly cetIbt?: boolean;
  readonly cetShstk?: boolean;
  readonly endbr64Count?: number;
  readonly ropGadgetDensityPerKb?: number;
  readonly forbiddenImports: readonly string[];
  readonly rawSyscallOpcodes: number;
  readonly rawInt80Opcodes: number;
  readonly rawSysenterOpcodes: number;
  readonly sectionCount: number;
  readonly binarySha256: string;
  readonly sectionMerkleRoot: string;
  readonly violations: readonly string[];
}

const SHA256_RE = /^[0-9a-f]{64}$/;

/** Strictly parses `binary-verifier-rs --self-test` JSON (fail-closed on any FP/FN or missing KAT). */
export function parseBinarySelfTestOutput(stdout: string): BinarySelfTestVerdict | null {
  try {
    const raw = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const total = typeof raw.total === "number" ? raw.total : 0;
    const tp = typeof raw.tp === "number" ? raw.tp : 0;
    const tn = typeof raw.tn === "number" ? raw.tn : 0;
    const fp = typeof raw.fp === "number" ? raw.fp : -1;
    const fn = typeof raw.fn === "number" ? raw.fn : -1;
    const sha256Kat = typeof raw.sha256_kat === "string" ? raw.sha256_kat : "FAIL";
    const zeroExternalCrates = raw.zero_external_crates === true;
    const passed =
      raw.PASS === true &&
      zeroExternalCrates &&
      sha256Kat === "PASS" &&
      total >= 6 &&
      tp + tn === total &&
      fp === 0 &&
      fn === 0;
    return {
      verifier: typeof raw.verifier === "string" ? raw.verifier : "unknown",
      zeroExternalCrates,
      sha256Kat,
      total,
      tp,
      tn,
      fp,
      fn,
      passed,
    };
  } catch {
    return null;
  }
}

function asStringArray(val: unknown): readonly string[] {
  return Array.isArray(val) ? val.filter((x): x is string => typeof x === "string") : [];
}

function asCount(val: unknown): number {
  return typeof val === "number" && Number.isSafeInteger(val) && val >= 0 ? val : 0;
}

function checkElfHardening(
  raw: Record<string, unknown>,
  forbiddenImports: readonly string[],
  violations: readonly string[],
): {
  readonly pie: boolean;
  readonly nxStack: boolean;
  readonly wxClean: boolean;
  readonly fullRelro: boolean;
  readonly hasRpath: boolean;
  readonly passed: boolean;
} {
  const pie = raw.pie === true;
  const nxStack = raw.nxStack === true;
  const wxClean = raw.wxClean === true;
  const fullRelro = raw.fullRelro === true;
  const hasRpath = raw.hasRpath === true;
  const passed =
    raw.PASS === true &&
    pie &&
    nxStack &&
    wxClean &&
    fullRelro &&
    !hasRpath &&
    forbiddenImports.length === 0 &&
    violations.length === 0;
  return { pie, nxStack, wxClean, fullRelro, hasRpath, passed };
}

function extractCetFields(raw: Record<string, unknown>): Partial<Elf64AuditVerdict> {
  return {
    ...(typeof raw.cetIbt === "boolean" ? { cetIbt: raw.cetIbt } : {}),
    ...(typeof raw.cetShstk === "boolean" ? { cetShstk: raw.cetShstk } : {}),
    ...(typeof raw.endbr64Count === "number" ? { endbr64Count: asCount(raw.endbr64Count) } : {}),
    ...(typeof raw.ropGadgetDensityPerKb === "number"
      ? { ropGadgetDensityPerKb: asCount(raw.ropGadgetDensityPerKb) }
      : {}),
  };
}

/** Strictly parses `binary-verifier-rs --audit <elf>` JSON (enforces SHA-256 & Merkle validity). */
export function parseElf64AuditOutput(stdout: string): Elf64AuditVerdict | null {
  try {
    const raw = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.schema !== "elf64-verify-1") {
      return null;
    }
    const binarySha256 = typeof raw.binarySha256 === "string" ? raw.binarySha256 : "";
    const sectionMerkleRoot =
      typeof raw.sectionMerkleRoot === "string" ? raw.sectionMerkleRoot : "";
    if (!SHA256_RE.test(binarySha256) || !SHA256_RE.test(sectionMerkleRoot)) return null;
    const violations = asStringArray(raw.violations);
    const forbiddenImports = asStringArray(raw.forbiddenImports);
    const flags = checkElfHardening(raw, forbiddenImports, violations);
    return {
      schema: "elf64-verify-1",
      ...flags,
      ...extractCetFields(raw),
      arch: typeof raw.arch === "string" ? raw.arch : "unknown",
      forbiddenImports,
      rawSyscallOpcodes: asCount(raw.rawSyscallOpcodes),
      rawInt80Opcodes: asCount(raw.rawInt80Opcodes),
      rawSysenterOpcodes: asCount(raw.rawSysenterOpcodes),
      sectionCount: asCount(raw.sectionCount),
      binarySha256,
      sectionMerkleRoot,
      violations,
    };
  } catch {
    return null;
  }
}
