/**
 * Shipwright v14.0 Pillar 5 (ADR-0039): Pure F1 Linux x86-64 cBPF-to-Z3 `QF_BV`
 * Formal Bytecode Verifier & Sandbox Self-Test Parser.
 *
 * Symbolically translates the exact `struct sock_filter[]` machine-code array
 * dumped from `native/sandbox-rs --dump-bpf` into a Z3 `QF_BV` formula and proves
 * across all 2^96 `(arch, nr, arg0)` bit-vector inputs that neither wrong-ABI calls,
 * forbidden syscalls, nor IPv4/IPv6/AF_PACKET sockets can ever reach `SECCOMP_RET_ALLOW`.
 */

export interface BpfInstruction {
  readonly pc: number;
  readonly code: number;
  readonly jt: number;
  readonly jf: number;
  readonly k: number;
}

export interface BpfDump {
  readonly schema: "seccomp-bpf-dump-1";
  readonly arch: string;
  readonly auditArch: number;
  readonly forbiddenSyscalls: readonly number[];
  readonly blockedSocketDomains: readonly number[];
  readonly instructions: readonly BpfInstruction[];
}

export interface SandboxSelfTestVerdict {
  readonly verifier: string;
  readonly zeroExternalCrates: boolean;
  readonly seccompActive: boolean;
  readonly noNewPrivs: boolean;
  readonly rlimitsEnforced?: boolean;
  readonly netNamespaceIsolated?: boolean;
  readonly landlockAbi: number;
  readonly blockedAfInet: boolean;
  readonly blockedAfInet6: boolean;
  readonly blockedPtrace: boolean;
  readonly allowedSafeSyscalls: boolean;
  /** Creating, moving and deleting regular files works inside the sandbox. */
  readonly allowedFileWork: boolean;
  readonly bpfInstructions: number;
  readonly passed: boolean;
}

const BPF_LD_W_ABS = 0x20;
const BPF_JMP_JEQ_K = 0x15;
const BPF_JMP_JGE_K = 0x35;
const BPF_RET_K = 0x06;
const AUDIT_ARCH_X86_64 = 0xc000003e;
const X32_SYSCALL_BIT = 0x40000000;
const SYS_SOCKET = 41;
const REQUIRED_FORBIDDEN_SYSCALLS: readonly number[] = [101, 165, 166, 272, 308, 321, 425, 438];
const REQUIRED_BLOCKED_DOMAINS: readonly number[] = [2, 10, 17];

function bv32(n: number): string {
  return `#x${(n >>> 0).toString(16).padStart(8, "0")}`;
}

function isBpfInstruction(v: unknown): v is BpfInstruction {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.pc === "number" &&
    typeof o.code === "number" &&
    typeof o.jt === "number" &&
    typeof o.jf === "number" &&
    typeof o.k === "number" &&
    Number.isSafeInteger(o.code) &&
    Number.isSafeInteger(o.jt) &&
    Number.isSafeInteger(o.jf) &&
    Number.isSafeInteger(o.k) &&
    o.jt >= 0 &&
    o.jf >= 0
  );
}

/** Parses `sandbox-rs --dump-bpf` JSON strictly. */
export function parseBpfDump(stdout: string): BpfDump | null {
  try {
    const raw = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || raw.schema !== "seccomp-bpf-dump-1") return null;
    if (!Array.isArray(raw.instructions) || raw.instructions.length === 0) return null;
    if (!raw.instructions.every(isBpfInstruction)) return null;
    const forbiddenSyscalls = Array.isArray(raw.forbiddenSyscalls)
      ? raw.forbiddenSyscalls.filter(
          (n): n is number => typeof n === "number" && Number.isSafeInteger(n),
        )
      : [];
    const blockedSocketDomains = Array.isArray(raw.blockedSocketDomains)
      ? raw.blockedSocketDomains.filter(
          (n): n is number => typeof n === "number" && Number.isSafeInteger(n),
        )
      : [];
    const auditArch = typeof raw.auditArch === "number" ? raw.auditArch : 0;
    if (auditArch <= 0 || forbiddenSyscalls.length === 0) return null;
    return {
      schema: "seccomp-bpf-dump-1",
      arch: typeof raw.arch === "string" ? raw.arch : "unknown",
      auditArch,
      forbiddenSyscalls,
      blockedSocketDomains,
      instructions: raw.instructions,
    };
  } catch {
    return null;
  }
}

function nextAccFor(ins: BpfInstruction) {
  if (ins.k === 4) return "arch";
  if (ins.k === 0) return "nr";
  if (ins.k === 16) return "arg0";
  return null;
}

function evalBpfNode(
  prog: readonly BpfInstruction[],
  pc: number,
  acc: string,
  depth: number,
): string | null {
  if (depth > 128 || pc < 0 || pc >= prog.length) return null;
  const ins = prog[pc];
  if (!ins) return null;
  if (ins.code === BPF_RET_K) return bv32(ins.k);
  if (ins.code === BPF_LD_W_ABS) {
    const nextAcc = nextAccFor(ins);
    if (!nextAcc) return null;
    return evalBpfNode(prog, pc + 1, nextAcc, depth + 1);
  }
  if (ins.code === BPF_JMP_JEQ_K || ins.code === BPF_JMP_JGE_K) {
    const tExpr = evalBpfNode(prog, pc + 1 + ins.jt, acc, depth + 1);
    const fExpr = evalBpfNode(prog, pc + 1 + ins.jf, acc, depth + 1);
    if (!tExpr || !fExpr) return null;
    const op = ins.code === BPF_JMP_JEQ_K ? "=" : "bvuge";
    return `(ite (${op} ${acc} ${bv32(ins.k)}) ${tExpr} ${fExpr})`;
  }
  return null;
}

/**
 * Compiles the exact `BpfDump` machine bytecode into a Z3 `QF_BV` SMT-LIB2 safety proof.
 * Enforces canonical x86-64 `AUDIT_ARCH`, x32 ABI kill (`nr >= 0x40000000`), required forbidden
 * syscalls/domains, and proves only `KILL_PROCESS`/`KILL_THREAD`/`ERRNO` actions are reachable.
 */
export function compileBpfToZ3Smt2(dump: BpfDump): string | null {
  if (dump.auditArch !== AUDIT_ARCH_X86_64) return null;
  const verdictExpr = evalBpfNode(dump.instructions, 0, "#x00000000", 0);
  if (!verdictExpr) return null;
  const mergedForb = [...new Set([...REQUIRED_FORBIDDEN_SYSCALLS, ...dump.forbiddenSyscalls])];
  const mergedDoms = [...new Set([...REQUIRED_BLOCKED_DOMAINS, ...dump.blockedSocketDomains])];
  const forbiddenClauses = mergedForb.map((nr) => `(= nr ${bv32(nr)})`);
  const domainClauses = mergedDoms.map((d) => `(= arg0 ${bv32(d)})`);
  const sockClause = `(and (= nr ${bv32(SYS_SOCKET)}) (or ${domainClauses.join(" ")}))`;
  const actionMask = "(bvand bpf_verdict #xffff0000)";
  const safeAction = `(or (= ${actionMask} #x80000000) (= ${actionMask} #x00000000) (= ${actionMask} #x00050000))`;
  return [
    "(set-logic QF_BV)",
    "(declare-const arch (_ BitVec 32))",
    "(declare-const nr (_ BitVec 32))",
    "(declare-const arg0 (_ BitVec 32))",
    `(define-fun bpf_verdict () (_ BitVec 32) ${verdictExpr})`,
    `; Negated safety: can ANY wrong-ABI, x32 syscall, forbidden syscall, or blocked socket bypass KILL/ERRNO?`,
    `(assert (not ${safeAction}))`,
    `(assert (or (not (= arch ${bv32(AUDIT_ARCH_X86_64)})) (bvuge nr ${bv32(X32_SYSCALL_BIT)}) ${forbiddenClauses.join(" ")} ${sockClause}))`,
    "(check-sat)",
  ].join("\n");
}

function safeInt(val: unknown): number {
  return typeof val === "number" && Number.isSafeInteger(val) ? val : 0;
}

/** Strictly parses `sandbox-rs --self-test` JSON (fail-closed on any kernel probe failure). */
export function parseSandboxSelfTestOutput(stdout: string): SandboxSelfTestVerdict | null {
  try {
    const raw = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const flags = {
      zeroExternalCrates: raw.zero_external_crates === true,
      seccompActive: raw.seccompActive === true,
      noNewPrivs: raw.noNewPrivs === true,
      blockedAfInet: raw.blockedAfInet === true,
      blockedAfInet6: raw.blockedAfInet6 === true,
      blockedPtrace: raw.blockedPtrace === true,
      allowedSafeSyscalls: raw.allowedSafeSyscalls === true,
      allowedFileWork: raw.allowedFileWork === true,
    };
    const bpfInstructions = safeInt(raw.bpfInstructions);
    const landlockAbi = safeInt(raw.landlockAbi);
    const passed =
      raw.PASS === true && Object.values(flags).every(Boolean) && bpfInstructions >= 10;
    return {
      verifier: typeof raw.verifier === "string" ? raw.verifier : "unknown",
      ...flags,
      ...(typeof raw.rlimitsEnforced === "boolean" ? { rlimitsEnforced: raw.rlimitsEnforced } : {}),
      ...(typeof raw.netNamespaceIsolated === "boolean"
        ? { netNamespaceIsolated: raw.netNamespaceIsolated }
        : {}),
      landlockAbi,
      bpfInstructions,
      passed,
    };
  } catch {
    return null;
  }
}
