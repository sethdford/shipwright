import { describe, expect, test } from "bun:test";
import { compileBpfToZ3Smt2, parseBpfDump, parseSandboxSelfTestOutput } from "./seccomp-bpf";

describe("seccomp-bpf (v14.0 Pillar 5)", () => {
  const sampleDumpJson = JSON.stringify({
    schema: "seccomp-bpf-dump-1",
    arch: "x86_64",
    auditArch: 0xc000003e,
    forbiddenSyscalls: [101],
    blockedSocketDomains: [2],
    instructions: [
      { pc: 0, code: 0x20, jt: 0, jf: 0, k: 4 },
      { pc: 1, code: 0x15, jt: 1, jf: 0, k: 0xc000003e },
      { pc: 2, code: 0x06, jt: 0, jf: 0, k: 0x80000000 },
      { pc: 3, code: 0x20, jt: 0, jf: 0, k: 0 },
      { pc: 4, code: 0x15, jt: 4, jf: 0, k: 101 },
      { pc: 5, code: 0x15, jt: 0, jf: 2, k: 41 },
      { pc: 6, code: 0x20, jt: 0, jf: 0, k: 16 },
      { pc: 7, code: 0x15, jt: 1, jf: 0, k: 2 },
      { pc: 8, code: 0x06, jt: 0, jf: 0, k: 0x7fff0000 },
      { pc: 9, code: 0x06, jt: 0, jf: 0, k: 0x00050001 },
    ],
  });

  test("compiles valid cBPF bytecode into QF_BV SMT-LIB2 and rejects unknown opcodes", () => {
    const dump = parseBpfDump(sampleDumpJson);
    expect(dump).not.toBeNull();
    const smt = dump ? compileBpfToZ3Smt2(dump) : null;
    expect(smt).toContain("(set-logic QF_BV)");
    expect(smt).toContain("#xc000003e");
    expect(smt).toContain("#x7fff0000");

    const badDump = dump
      ? { ...dump, instructions: [{ pc: 0, code: 0xff, jt: 0, jf: 0, k: 0 }] }
      : null;
    expect(badDump ? compileBpfToZ3Smt2(badDump) : "err").toBeNull();
  });

  test("enforces all kernel enforcement flags in parseSandboxSelfTestOutput", () => {
    const ok = parseSandboxSelfTestOutput(
      '{"verifier":"sandbox-rs","zero_external_crates":true,"seccompActive":true,"noNewPrivs":true,"landlockAbi":0,"blockedAfInet":true,"blockedAfInet6":true,"blockedPtrace":true,"allowedSafeSyscalls":true,"allowedFileWork":true,"bpfInstructions":23,"PASS":true}',
    );
    expect(ok?.passed).toBe(true);
    const leaked = parseSandboxSelfTestOutput(
      '{"verifier":"sandbox-rs","zero_external_crates":true,"seccompActive":true,"noNewPrivs":true,"landlockAbi":0,"blockedAfInet":false,"blockedAfInet6":true,"blockedPtrace":true,"allowedSafeSyscalls":true,"allowedFileWork":true,"bpfInstructions":23,"PASS":true}',
    );
    expect(leaked?.passed).toBe(false);
    const useless = parseSandboxSelfTestOutput(
      '{"verifier":"sandbox-rs","zero_external_crates":true,"seccompActive":true,"noNewPrivs":true,"landlockAbi":7,"blockedAfInet":true,"blockedAfInet6":true,"blockedPtrace":true,"allowedSafeSyscalls":true,"allowedFileWork":false,"bpfInstructions":23,"PASS":true}',
    );
    expect(useless?.passed).toBe(false);
  });
});
