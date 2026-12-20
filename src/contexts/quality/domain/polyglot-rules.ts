/**
 * Declarative polyglot SpecGuard Pro rule tables (Rust, C/C++, Solidity, Lean 4, Rattle/AnTT).
 * Pure F1 companion to `polyglot-specguard.ts`.
 */
export type PolyglotSeverity = "CRITICAL" | "HIGH" | "MEDIUM";

export interface PolyglotRuleDef {
  readonly ruleId: string;
  readonly severity: PolyglotSeverity;
  readonly re: RegExp;
  readonly message: string;
}

export const RUST_RULES: readonly PolyglotRuleDef[] = [
  {
    ruleId: "SG-RUST-001",
    severity: "CRITICAL",
    re: /kani::assume\s*\(\s*false\s*\)|requires\s*\(\s*false\s*\)/,
    message: "Vacuous Kani/Verus assume(false) or requires(false) spec cheat",
  },
  {
    ruleId: "SG-RUST-002",
    severity: "HIGH",
    re: /\b(?:std::mem|core::mem|mem)::transmute\b/,
    message: "Unsafe mem::transmute bypasses Rust type invariants",
  },
  {
    ruleId: "SG-RUST-003",
    severity: "HIGH",
    re: /\bunreachable_unchecked\s*\(/,
    message: "Unsafe unreachable_unchecked UB escape hatch",
  },
  {
    ruleId: "SG-RUST-004",
    severity: "HIGH",
    re: /#!?\s*\[\s*allow\s*\([^)]*arithmetic_overflow/,
    message: "Silenced Rust arithmetic_overflow lint",
  },
  {
    ruleId: "SG-RUST-005",
    severity: "MEDIUM",
    re: /\b(?:todo|unimplemented)!\s*\(/,
    message: "Incomplete proof/implementation stub (todo!/unimplemented!)",
  },
];

export const C_RULES: readonly PolyglotRuleDef[] = [
  {
    ruleId: "SG-C-001",
    severity: "CRITICAL",
    re: /\b(?:gets|strcpy|strcat|sprintf)\s*\(/,
    message: "Unbounded C buffer operation (buffer overflow risk)",
  },
  {
    ruleId: "SG-C-002",
    severity: "CRITICAL",
    re: /__builtin_assume\s*\(\s*0\s*\)|assert\s*\(\s*0\s*\)/,
    message: "Vacuous C verification assumption / unreachable cheat",
  },
];

export const SOL_RULES: readonly PolyglotRuleDef[] = [
  {
    ruleId: "SG-SOL-001",
    severity: "CRITICAL",
    re: /\bvm\.assume\s*\(\s*false\s*\)|\brequire\s*\(\s*false\b/,
    message: "Vacuous Foundry/Certora vm.assume(false) or require(false) spec cheat",
  },
  {
    ruleId: "SG-SOL-002",
    severity: "CRITICAL",
    re: /\btx\.origin\b/,
    message: "tx.origin authorization vulnerability (phishing bypass)",
  },
  {
    ruleId: "SG-SOL-003",
    severity: "CRITICAL",
    re: /\.delegatecall\s*\(/,
    message: "Low-level delegatecall storage-hijack surface",
  },
  {
    ruleId: "SG-SOL-004",
    severity: "HIGH",
    re: /\bunchecked\s*\{/,
    message: "Solidity unchecked arithmetic block disables overflow protection",
  },
];

export const LEAN_RULES: readonly PolyglotRuleDef[] = [
  {
    ruleId: "SG-LEAN-001",
    severity: "CRITICAL",
    re: /\b(?:sorry|admit|axiom|native_decide|implemented_by)\b/,
    message: "Lean 4 trust-surface escape hatch",
  },
  {
    ruleId: "SG-LEAN-002",
    severity: "CRITICAL",
    re: /\(\s*\w+\s*:\s*(?:False|Empty|0\s*=\s*1)\s*\)/,
    message: "Vacuous Lean 4 theorem hypothesis",
  },
];

export const RATTLE_RULES: readonly PolyglotRuleDef[] = [
  {
    ruleId: "SG-RATTLE-001",
    severity: "CRITICAL",
    re: /\brequires\b[^{]*\{\s*(?:false|False|0\s*=\s*1|1\s*=\s*0)\s*\}/,
    message: "Vacuous Rattle requires { false } contract makes proof obligation trivial",
  },
  {
    ruleId: "SG-RATTLE-002",
    severity: "HIGH",
    re: /\bensures\b[^{]*\{\s*(?:true|True)\s*\}|\bpanics_only_if\b[^{]*\{\s*(?:true|True)\s*\}/,
    message: "Tautological Rattle ensures { true } or unconditional panics_only_if { true }",
  },
  {
    ruleId: "SG-RATTLE-003",
    severity: "CRITICAL",
    re: /\b(?:sorry|admit|postulate|trust_me)\b/,
    message: "Rattle/AnTT trust-surface escape hatch (sorry/admit/postulate/trust_me)",
  },
];
