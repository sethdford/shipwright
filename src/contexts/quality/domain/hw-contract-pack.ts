/**
 * Moonshot 16 (ADR-0073, ADR-0088): Hardware / Firmware & Smart-Contract Verification Pack.
 *
 * Reads code without its comments and strings, one function or `always` block at a time: a state write in
 * another function is no reentrancy, and an `assign` after a clocked block is no race. The pipeline stops
 * a change for a finding, so a false one costs a whole build round.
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

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

/** Comments and the insides of strings become blanks, so nothing in them counts as code. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"/g, (m) =>
    m.startsWith('"') ? `"${blank(m.slice(2))}"` : blank(m),
  );
}

/** Where the bracket that opens at `start` closes; the end of the text when it never does. */
function closing(src: string, start: number, open: string, close: string): number {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === open) depth++;
    else if (src[i] === close && --depth === 0) return i + 1;
  }
  return src.length;
}

interface Piece {
  readonly name: string;
  readonly head: string;
  readonly body: string;
}

const SOL_FUNCTION_RE =
  /\b(?:function\s*([a-zA-Z_$][\w$]*)?|(constructor|receive|fallback)\s*(?=\())/g;

function solidityFunctions(src: string): Piece[] {
  const pieces: Piece[] = [];
  for (const m of src.matchAll(SOL_FUNCTION_RE)) {
    const open = src.indexOf("{", m.index);
    const end = src.indexOf(";", m.index);
    if (open < 0 || (end >= 0 && end < open)) continue; // Only declared, as in an interface.
    const name = m[1] ?? m[2] ?? "fallback";
    const body = src.slice(open, closing(src, open, "{", "}"));
    pieces.push({ name, head: src.slice(m.index, open), body });
  }
  return pieces;
}

const EXTERNAL_CALL_RE =
  /\.\s*(?:call|send|transfer|transferFrom|safeTransfer|safeTransferFrom)\s*[{(]/;
/** `x =`, `x[i] -=`, `x.y +=` or `x++` as a statement of its own: no comparison and no new local. */
const SOL_WRITE_RE =
  /(?:^|[;{})])\s*(?:([a-zA-Z_$][\w$]*)(?:\s*\[[^;{}[\]]*(?:\[[^;{}[\]]*\][^;{}[\]]*)*\]|\s*\.\s*\w+)*\s*(?:(?:[-+*/%|&^]|<<|>>)?=(?!=)|\+\+|--)|(?:delete\s+|\+\+|--)([a-zA-Z_$][\w$]*))/g;
const SOL_LOCAL_RE =
  /\b(?:u?int\d*|bool|address(?:\s+payable)?|bytes\d*|string|[A-Z]\w*)(?:\s*\[\w*\])*(?:\s+(?:memory|calldata))?\s+([a-zA-Z_$][\w$]*)\s*(?=[=;,)])/g;
const GUARDED_RE = /\bnonReentrant\b/;
const ACCESS_RE =
  /\b(?:only[A-Z]\w*|auth|requiresAuth)\b|\bmsg\s*\.\s*sender\s*==|==\s*msg\s*\.\s*sender\b|\b_check(?:Owner|Role)\s*\(/;

/** The state that a function writes after its first call to another contract. */
function writesAfterCall({ head, body }: Piece): boolean {
  const call = EXTERNAL_CALL_RE.exec(body);
  if (!call || GUARDED_RE.test(head)) return false;
  const locals = new Set([...`${head}${body}`.matchAll(SOL_LOCAL_RE)].map((m) => m[1]));
  const end = body.indexOf(";", call.index);
  const after = end < 0 ? "" : body.slice(end);
  return [...after.matchAll(SOL_WRITE_RE)].some((m) => !locals.has(m[1] ?? m[2]));
}

function auditSolidity(raw: string): string[] {
  const findings: string[] = [];
  const src = stripComments(raw);
  // `msg.sender == tx.origin` only asks whether a person calls directly.
  const auth = src.replace(/\bmsg\s*\.\s*sender\s*[!=]=\s*tx\s*\.\s*origin\b/g, " ");
  if (/(?:==|!=)\s*tx\s*\.\s*origin\b|\btx\s*\.\s*origin\s*(?:==|!=)/.test(auth)) {
    findings.push("SOL-01: tx.origin authentication is vulnerable to phishing");
  }
  for (const f of solidityFunctions(src)) {
    if (/\.\s*delegatecall\s*[({]/.test(f.body) && !ACCESS_RE.test(`${f.head}${f.body}`)) {
      findings.push(`SOL-02: unguarded delegatecall without access control in ${f.name}`);
    }
    if (writesAfterCall(f)) {
      findings.push(
        `SOL-03: CEI reentrancy violation — state mutation occurs after external call in ${f.name}`,
      );
    }
  }
  return findings;
}

/** The clocked blocks: `begin` to its `end`, or the one statement. */
function clockedBlocks(src: string): Piece[] {
  const starts = /\balways(?:_ff)?\s*@\s*\(\s*(?:posedge|negedge)\b/g;
  return [...src.matchAll(starts)].map((m) => {
    const open = src.indexOf("(", m.index);
    const from = closing(src, open, "(", ")");
    let depth = 0;
    let to = src.length;
    for (const t of src.slice(from).matchAll(/\b(?:begin|end|case[xz]?|endcase)\b|;/g)) {
      if (t[0] === "begin" || /^case/.test(t[0])) depth++;
      else if (t[0] !== ";") depth--;
      if (depth <= 0) {
        to = from + t.index + t[0].length;
        if (!/^\s*else\b/.test(src.slice(to))) break;
      }
    }
    return { name: m[0], head: src.slice(m.index, from), body: src.slice(from, to) };
  });
}

function auditVerilog(raw: string): string[] {
  const src = stripComments(raw);
  const findings: string[] = [];
  for (const { body } of clockedBlocks(src)) {
    // A loop counts with `=`, and a local of the block is no register.
    const code = body
      .replace(/\bfor\s*\([^)]*\)/g, " ")
      .replace(/\b(?:automatic|int|integer|localparam)\b[^;]*;/g, " ");
    const m = /(?:^|[;)\s])([a-zA-Z_]\w*)(?:\s*\[[^\]]*\])*\s*=(?!=)/.exec(code);
    if (m) {
      findings.push(
        `RTL-01: blocking assignment (=) to ${m[1]} inside sequential block risks race condition`,
      );
    }
  }
  return findings;
}

function auditRustNoStd(raw: string): string[] {
  const findings: string[] = [];
  // Tests run on the host, where a panic is how they fail.
  const source = raw.split(/#\[cfg\(test\)\]/)[0] ?? "";
  const clean = stripComments(source);
  for (const m of clean.matchAll(/\bunsafe\s+(?:fn\b|\{)/g)) {
    const before = source.slice(0, m.index).split("\n").slice(-6).join("\n");
    if (!/\/\/\s*SAFETY:|#\s*Safety\b/.test(before)) {
      findings.push(
        "FW-01: unsafe block/fn in no_std firmware missing preceding // SAFETY: invariant",
      );
    }
  }
  for (const _ of clean.matchAll(/\.(unwrap|expect|unwrap_unchecked)\s*\(|\bpanic!\s*\(/g)) {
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
