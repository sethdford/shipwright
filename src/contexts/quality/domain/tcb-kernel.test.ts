import { describe, expect, test } from "bun:test";
import type { Elf64AuditVerdict } from "./binary-verifier";
import { parseNativeTcbOutput, verifyTcbBinaryAttestation } from "./tcb-kernel";

const H1 = "a".repeat(64);
const H2 = "b".repeat(64);

describe("tcb-kernel (v14.0 Pillar 6)", () => {
  test("parses valid native TCB verdict and verifies bit-exact ELF64 cross-attestation", () => {
    const tcb = parseNativeTcbOutput(
      JSON.stringify({
        verifier: "tcb-kernel-rs",
        zero_external_crates: true,
        zero_js_runtime_in_tcb: true,
        sha256_kat: "PASS",
        lean4_mirror: ["FenceToken", "IfcLattice", "DroTailCvar", "LratSoundness"],
        total: 9,
        tp: 5,
        tn: 4,
        fp: 0,
        fn: 0,
        selfSha256: H1,
        receiptDigest: H2,
        PASS: true,
      }),
    );
    expect(tcb?.passed).toBe(true);

    const elf: Elf64AuditVerdict = {
      schema: "elf64-verify-1",
      passed: true,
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
      sectionCount: 35,
      binarySha256: H1,
      sectionMerkleRoot: H2,
      violations: [],
    };
    expect(verifyTcbBinaryAttestation(tcb, elf).attested).toBe(true);
    expect(verifyTcbBinaryAttestation(tcb, { ...elf, binarySha256: H2 }).attested).toBe(false);
  });
});
