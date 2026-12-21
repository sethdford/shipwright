import { describe, expect, test } from "bun:test";
import { parseBinarySelfTestOutput, parseElf64AuditOutput } from "./binary-verifier";

const HEX64 = "a".repeat(64);

describe("binary-verifier (v14.0 Pillar 4)", () => {
  test("parses valid binary-verifier-rs self-test and rejects any FP/FN or missing zero-crate proof", () => {
    const ok = parseBinarySelfTestOutput(
      '{"verifier":"binary-verifier-rs","zero_external_crates":true,"sha256_kat":"PASS","total":6,"tp":5,"tn":1,"fp":0,"fn":0,"PASS":true}',
    );
    expect(ok?.passed).toBe(true);
    const badFp = parseBinarySelfTestOutput(
      '{"verifier":"binary-verifier-rs","zero_external_crates":true,"sha256_kat":"PASS","total":6,"tp":5,"tn":0,"fp":1,"fn":0,"PASS":true}',
    );
    expect(badFp?.passed).toBe(false);
    const badCrates = parseBinarySelfTestOutput(
      '{"verifier":"binary-verifier-rs","zero_external_crates":false,"sha256_kat":"PASS","total":6,"tp":5,"tn":1,"fp":0,"fn":0,"PASS":true}',
    );
    expect(badCrates?.passed).toBe(false);
  });

  test("enforces ELF64 hardening flags and rejects spoofed PASS when NX or RELRO is false", () => {
    const clean = parseElf64AuditOutput(
      JSON.stringify({
        schema: "elf64-verify-1",
        PASS: true,
        arch: "x86_64",
        pie: true,
        nxStack: true,
        wxClean: true,
        fullRelro: true,
        hasRpath: false,
        forbiddenImports: [],
        rawSyscallOpcodes: 0,
        rawInt80Opcodes: 0,
        rawSysenterOpcodes: 0,
        sectionCount: 28,
        binarySha256: HEX64,
        sectionMerkleRoot: HEX64,
        violations: [],
      }),
    );
    expect(clean?.passed).toBe(true);

    const spoofed = parseElf64AuditOutput(
      JSON.stringify({
        schema: "elf64-verify-1",
        PASS: true,
        arch: "x86_64",
        pie: true,
        nxStack: false,
        wxClean: true,
        fullRelro: true,
        hasRpath: false,
        forbiddenImports: [],
        sectionCount: 28,
        binarySha256: HEX64,
        sectionMerkleRoot: HEX64,
        violations: [],
      }),
    );
    expect(spoofed?.passed).toBe(false);
    expect(parseElf64AuditOutput('{"schema":"elf64-verify-1","binarySha256":"bad"}')).toBeNull();
  });
});
