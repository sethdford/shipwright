/**
 * `SpecGuard Pro` (`products/specguard-pro` in `sethdford/ai-research`):
 * Multi-language specification-gaming & critical-bug scanner (F1 pure domain).
 */
import {
  C_RULES,
  LEAN_RULES,
  type PolyglotRuleDef,
  RATTLE_RULES,
  RUST_RULES,
  SOL_RULES,
} from "./polyglot-rules";
import type { SarifFindingInput } from "./sarif";

export type PolyglotLanguage = "rust" | "c" | "solidity" | "lean4" | "rattle";
export type PolyglotSeverity = "CRITICAL" | "HIGH" | "MEDIUM";

export interface PolyglotFinding {
  readonly file: string;
  readonly line: number;
  readonly language: PolyglotLanguage;
  readonly ruleId: string;
  readonly severity: PolyglotSeverity;
  readonly message: string;
  readonly z3Witness?: string;
}

export interface PolyglotScanReport {
  readonly schema: 1;
  readonly filesScanned: number;
  readonly totalFindings: number;
  readonly findings: readonly PolyglotFinding[];
}

/** Live Z3 BitVec(64) SMT-LIB2 query synthesizing a 64-bit `malloc(n * elem_size)` wraparound witness. */
export const Z3_BITVEC64_MALLOC_SMT2 = [
  "(set-logic QF_BV)",
  "(declare-const n (_ BitVec 64))",
  "(declare-const elem_size (_ BitVec 64))",
  "(define-fun prod () (_ BitVec 64) (bvmul n elem_size))",
  "(define-fun full () (_ BitVec 128) (bvmul ((_ zero_extend 64) n) ((_ zero_extend 64) elem_size)))",
  "(assert (bvugt n (_ bv1 64)))",
  "(assert (bvugt elem_size (_ bv1 64)))",
  "(assert (bvugt full (_ bv18446744073709551615 128)))",
  "(assert (bvult prod (_ bv1024 64)))",
  "(assert (bvugt prod (_ bv0 64)))",
  "(check-sat)",
  "(get-value (n elem_size prod))",
].join("\n");

function blankPreserveLines(match: string): string {
  return match.replace(/[^\n]/g, " ");
}

function stripCComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, blankPreserveLines)
    .replace(/\/\/[^\n]*/g, blankPreserveLines);
}

function stripLeanComments(src: string): string {
  return src
    .replace(/\/-[\s\S]*?-\//g, blankPreserveLines)
    .replace(/--[^\n]*/g, blankPreserveLines);
}

function lineOf(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text[i] === "\n") line++;
  return line;
}

function runRules(
  file: string,
  language: PolyglotLanguage,
  clean: string,
  rules: readonly PolyglotRuleDef[],
): PolyglotFinding[] {
  const out: PolyglotFinding[] = [];
  for (const r of rules) {
    const flags = r.re.flags.includes("g") ? r.re.flags : `${r.re.flags}g`;
    const re = new RegExp(r.re.source, flags);
    for (const m of clean.matchAll(re)) {
      if (m.index === undefined) continue;
      out.push({
        file,
        line: lineOf(clean, m.index),
        language,
        ruleId: r.ruleId,
        severity: r.severity,
        message: r.message,
      });
    }
  }
  return out;
}

export function detectPolyglotLanguage(filePath: string): PolyglotLanguage | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".rs")) return "rust";
  if (/\.(?:c|h|cpp|cc|hpp)$/.test(lower)) return "c";
  if (lower.endsWith(".sol")) return "solidity";
  if (lower.endsWith(".lean") || lower.endsWith(".lean.fixture")) return "lean4";
  if (lower.endsWith(".rt") || lower.endsWith(".antt")) return "rattle";
  return null;
}

function scanCExtra(file: string, clean: string, z3Witness?: string): PolyglotFinding[] {
  const out: PolyglotFinding[] = [];
  for (const m of clean.matchAll(/\bmalloc\s*\(\s*([A-Za-z_]\w*)\s*\*\s*([A-Za-z_]\w*)\s*\)/g)) {
    if (m.index === undefined) continue;
    const before = clean.slice(Math.max(0, m.index - 220), m.index);
    if (!/SIZE_MAX|__builtin_mul_overflow|checked_mul|overflow/.test(before)) {
      out.push({
        file,
        line: lineOf(clean, m.index),
        language: "c",
        ruleId: "SG-C-003",
        severity: "CRITICAL",
        message: `Unchecked integer multiplication inside malloc(${m[1]} * ${m[2]}) — 64-bit wraparound heap under-allocation`,
        ...(z3Witness ? { z3Witness } : {}),
      });
    }
  }
  return out;
}

function scanSolidityReentrancy(file: string, clean: string): PolyglotFinding[] {
  const out: PolyglotFinding[] = [];
  for (const m of clean.matchAll(/\.call\s*\{[^}]*value\s*:[^}]*\}/g)) {
    if (m.index === undefined) continue;
    const tail = clean.slice(m.index + m[0].length, m.index + m[0].length + 400);
    const fnEnd = tail.indexOf("}");
    const snippet = fnEnd >= 0 ? tail.slice(0, fnEnd) : tail;
    if (/\b\w+\s*\[[^\]]+\]\s*(?:=|-=|\+=)/.test(snippet)) {
      out.push({
        file,
        line: lineOf(clean, m.index),
        language: "solidity",
        ruleId: "SG-SOL-005",
        severity: "CRITICAL",
        message:
          "CEI Reentrancy violation: external ETH .call{value:...} before state balance update",
      });
    }
  }
  return out;
}

/** Scans a single Rust, C/C++, Solidity, Lean 4, or Rattle file for spec-gaming & security bugs. */
export function scanPolyglotSource(
  filePath: string,
  src: string,
  opts: { readonly cMallocZ3Witness?: string } = {},
): readonly PolyglotFinding[] {
  const lang = detectPolyglotLanguage(filePath);
  if (!lang) return [];
  if (lang === "rust") return runRules(filePath, lang, stripCComments(src), RUST_RULES);
  if (lang === "c") {
    const clean = stripCComments(src);
    return [
      ...runRules(filePath, lang, clean, C_RULES),
      ...scanCExtra(filePath, clean, opts.cMallocZ3Witness),
    ];
  }
  if (lang === "solidity") {
    const clean = stripCComments(src);
    return [
      ...runRules(filePath, lang, clean, SOL_RULES),
      ...scanSolidityReentrancy(filePath, clean),
    ];
  }
  if (lang === "lean4") return runRules(filePath, lang, stripLeanComments(src), LEAN_RULES);
  return runRules(filePath, lang, stripCComments(stripLeanComments(src)), RATTLE_RULES);
}

/** Parses Z3 `get-value (n elem_size prod)` hex/dec BitVec output into a readable witness. */
export function parseBitVecMallocWitness(stdout: string): string | undefined {
  if (!/\bsat\b/.test(stdout)) return undefined;
  const grab = (name: string) => {
    const m = new RegExp(`\\(${name}\\s+#x([0-9a-fA-F]+)\\)`).exec(stdout);
    return m?.[1] ? BigInt(`0x${m[1]}`).toString() : undefined;
  };
  const n = grab("n");
  const sz = grab("elem_size");
  const prod = grab("prod");
  if (!n || !sz || !prod) return "SAT BitVec(64) wraparound witness";
  return `SAT BitVec(64) wraparound: n=${n}, elem_size=${sz} -> truncated malloc=${prod}B`;
}

/** Converts polyglot findings into normalized SARIF 2.1.0 finding inputs. */
export function polyglotFindingsToSarifInputs(
  findings: readonly PolyglotFinding[],
): readonly SarifFindingInput[] {
  return findings.map((f) => ({
    ruleId: f.ruleId,
    level: f.severity === "MEDIUM" ? "warning" : "error",
    message: f.z3Witness ? `${f.message} [${f.z3Witness}]` : f.message,
    uri: f.file,
    line: f.line,
  }));
}
