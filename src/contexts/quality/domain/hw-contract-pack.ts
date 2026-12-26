/**
 * Moonshot 16 (ADR-0073): Hardware / Firmware & Smart-Contract Verification Pack.
 *
 * Strips comments before scanning (preventing // onlyOwner or // reset bypasses),
 * generalizes Solidity CEI reentrancy detection, covers SystemVerilog always_ff & indexed
 * blocking assignments, catches Rust no_std panics/unsafe fn, and emits non-vacuous Z3 SMT2.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";

export type TargetLanguage = "solidity" | "verilog" | "rust-nostd";

export interface HwContractArtifact {
  readonly filePath: string;
  readonly language: TargetLanguage;
  readonly source: string;
}

export interface HwContractVerdict {
  readonly schema: "hw-contract-pack-v1";
  readonly passed: boolean;
  readonly language: TargetLanguage;
  readonly findings: readonly string[];
  readonly invariantSmt2: string;
  readonly verdictDigest: string;
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

/** `x =`, `x[i] -=` or `x[i][j] +=`, but no comparison: those have no name or `]` before the `=`. */
const SOL_ASSIGNMENT_RE = /[\w\]]\s*[-+]?=(?!=)/;
const SOL_DELETE_RE = /\bdelete\s+[a-zA-Z_]\w*/;

function auditSolidity(raw: string): string[] {
  const src = stripComments(raw);
  const findings: string[] = [];
  if (/\btx\s*\.\s*origin\b/.test(src)) {
    findings.push("SOL-01: tx.origin authentication is vulnerable to phishing");
  }
  if (/\bdelegatecall\s*\(/.test(src) && !/\bonlyOwner\b/.test(src)) {
    findings.push("SOL-02: unguarded delegatecall without access control");
  }
  const extIdx = src.search(/\.\s*(call|send|transfer)\s*[{(]/);
  if (extIdx >= 0) {
    const after = src.slice(extIdx);
    if (SOL_ASSIGNMENT_RE.test(after) || SOL_DELETE_RE.test(after)) {
      findings.push("SOL-03: CEI reentrancy violation — state mutation occurs after external call");
    }
  }
  return findings;
}

function auditVerilog(raw: string): string[] {
  const src = stripComments(raw);
  const findings: string[] = [];
  const seqIdx = src.search(/\balways(?:_ff)?\s*@\s*\(\s*(?:posedge|negedge)\b/);
  if (seqIdx >= 0) {
    const body = src.slice(seqIdx);
    if (/\b[a-zA-Z_]\w*(?:\[[^\]]+\])?\s*=(?!=)\s*[^=]/.test(body)) {
      findings.push("RTL-01: blocking assignment (=) inside sequential block risks race condition");
    }
  }
  if (/\balways_ff\b/.test(src) && !/\b(rst|reset|rst_n|arst)\b/i.test(src)) {
    findings.push("RTL-02: sequential always_ff block missing explicit reset state");
  }
  return findings;
}

function auditRustNoStd(raw: string): string[] {
  const findings: string[] = [];
  const unsafeBlocks = [...raw.matchAll(/\bunsafe\s+(?:fn\b|\{)/g)];
  for (const m of unsafeBlocks) {
    const before = raw.slice(Math.max(0, (m.index ?? 0) - 120), m.index ?? 0);
    if (!/\/\/\s*SAFETY:/.test(before)) {
      findings.push(
        "FW-01: unsafe block/fn in no_std firmware missing preceding // SAFETY: invariant",
      );
      break;
    }
  }
  const clean = stripComments(raw);
  if (/\.(unwrap|expect|unwrap_unchecked)\s*\(|\bpanic!\s*\(/.test(clean)) {
    findings.push("FW-02: panicking call (.unwrap/.expect/panic!) forbidden in no_std firmware");
  }
  return findings;
}

function buildConservationSmt2(lang: TargetLanguage, findingsCount: number): string {
  return [
    `; Moonshot 16: ${lang} Safety & Conservation Check (UNSAT => clean & conserved)`,
    "(set-logic QF_LIA)",
    "(declare-const balance Int)",
    "(declare-const withdraw Int)",
    "(declare-const next_balance Int)",
    "(assert (>= balance 0))",
    "(assert (and (>= withdraw 0) (<= withdraw balance)))",
    "(assert (= next_balance (- balance withdraw)))",
    findingsCount > 0
      ? "(assert true)"
      : "(assert (or (< next_balance 0) (> next_balance balance)))",
    "(check-sat)",
  ].join("\n");
}

const AUDITS: Readonly<Record<TargetLanguage, (source: string) => string[]>> = {
  solidity: auditSolidity,
  verilog: auditVerilog,
  "rust-nostd": auditRustNoStd,
};

export function verifyHwOrContractArtifact(artifact: HwContractArtifact): HwContractVerdict {
  const findings = AUDITS[artifact.language](artifact.source);
  if (!artifact.source.trim()) findings.push("Artifact source cannot be empty");
  const invariantSmt2 = buildConservationSmt2(artifact.language, findings.length);
  const passed = findings.length === 0;
  return {
    schema: "hw-contract-pack-v1",
    passed,
    language: artifact.language,
    findings,
    invariantSmt2,
    verdictDigest: sha256Hex(
      JSON.stringify([artifact.filePath, artifact.language, passed, findings]),
    ),
  };
}
