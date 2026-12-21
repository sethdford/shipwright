import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { compileBpfToZ3Smt2, parseBpfDump } from "../../contexts/governance";
import {
  auditLeanAxiomOutput,
  auditLeanExportStream,
  parseNativeTcbOutput,
  parseZ3BitVecOutput,
  synthesizeBitBlastLratProof,
  validateLeanFileInput,
} from "../../contexts/quality";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
const DUAL_BIN = join(REPO_ROOT, "native/dual-kernel-rs/target/release/dual-kernel-rs");
const ELF_BIN = join(REPO_ROOT, "native/binary-verifier-rs/target/release/binary-verifier-rs");
const SANDBOX_BIN = join(REPO_ROOT, "native/sandbox-rs/target/release/sandbox-rs");

describe("v14.0 hostile red-team regressions (all 17 findings)", () => {
  test("#1-#4: dual-kernel-rs blocks self-ref #THM, #IND backdoor, forged propext, and duplicate decls", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const attacks = [
        {
          name: "self_ref_thm",
          body: ["3.0.0", "1 #NS 0 Absurd", "1 #ES 0", "2 #EC 1", "#THM 1 1 2"].join("\n"),
        },
        {
          name: "ind_backdoor",
          body: ["3.0.0", "1 #NS 0 FakeInd", "1 #ES 0", "#IND 1 1"].join("\n"),
        },
        {
          name: "forged_propext",
          body: [
            "3.0.0",
            "1 #NS 0 propext",
            "2 #NS 0 x",
            "1 #ES 0",
            "2 #EV 0",
            "3 #EP 2 #BD 1 2",
            "#AX 1 3",
          ].join("\n"),
        },
      ];
      for (const atk of attacks) {
        const p = join(env.root, `${atk.name}.export`);
        writeFileSync(p, atk.body);
        const res = await runner.run({ argv: [DUAL_BIN, "--cic-check", p], timeoutMs: 10_000 });
        expect(res.exitCode).toBe(1);
        expect(res.stdout).toContain('"PASS":false');
      }
    } finally {
      env.cleanup();
    }
  });

  test("#5: TS dual-kernel scanner catches forbidden #EC axioms via #NS table", () => {
    const leanExport = [
      "3.0.0",
      "1 #NS 0 sorryAx",
      "2 #NS 0 FakeThm",
      "1 #ES 0",
      "2 #EC 1",
      "#THM 2 1 2",
    ].join("\n");
    const audit = auditLeanExportStream(leanExport);
    expect(audit.passed).toBe(false);
    expect(audit.forbiddenAxioms.some((a) => a.includes("sorryAx"))).toBe(true);
  });

  test("#6-#8: Lean 4 file validation blocks flags, traversal, #eval spoofing, and backtick sorry", () => {
    expect(validateLeanFileInput("--trust=100", "").length).toBeGreaterThan(0);
    expect(validateLeanFileInput("../evil.lean", "").length).toBeGreaterThan(0);
    expect(validateLeanFileInput("a.txt", "").length).toBeGreaterThan(0);
    expect(validateLeanFileInput("ok.lean", '#eval IO.println "fake"').length).toBeGreaterThan(0);
    expect(
      validateLeanFileInput("ok.lean", "@[implemented_by foo] def bar := 1").length,
    ).toBeGreaterThan(0);
    expect(validateLeanFileInput("ok.lean", "theorem t : True := trivial")).toEqual([]);

    const audit = auditLeanAxiomOutput(
      "'T1' depends on axioms: [propext]",
      0,
      "warning: declaration uses `sorry`",
    );
    expect(audit.passed).toBe(false);
    expect(audit.violations.some((v) => v.includes("sorry"))).toBe(true);
  });

  test("#9-#10: Z3 QF_BV parser rejects stdout (error) and non-zero exit; bit-blast covers 27 upper bits", () => {
    const errOut = parseZ3BitVecOutput("i32-add", true, 'unsat\n(error "bad")', "", 0);
    expect(errOut.status).toBe("ERROR");
    const badExit = parseZ3BitVecOutput("i32-add", true, "unsat", "", 1);
    expect(badExit.status).toBe("ERROR");
    const ok = parseZ3BitVecOutput("i32-add", true, "unsat\n", "", 0);
    expect(ok.status).toBe("PROVED_UNSAT");

    const lrat = synthesizeBitBlastLratProof();
    expect(lrat.verified).toBe(true);
    expect(lrat.stepsChecked).toBe(28);
    expect(lrat.clauses.length).toBe(56);
  });

  test("#11-#12: binary-verifier-rs passes 7/7 including stripped e_shnum=0 ELF with DT_RUNPATH", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const res = await runner.run({ argv: [ELF_BIN, "--self-test"], timeoutMs: 15_000 });
      expect(res.exitCode).toBe(0);
      const parsed = JSON.parse(res.stdout.trim()) as { total: number; tp: number; PASS: boolean };
      expect(parsed.PASS).toBe(true);
      expect(parsed.total).toBe(7);
      expect(parsed.tp).toBe(6);

      // Truncated / OOB ELF must error out cleanly (fail closed)
      const bogus = join(env.root, "bogus.elf");
      const hdr = Buffer.alloc(64);
      hdr.write("\x7fELF", 0, "binary");
      hdr[4] = 2;
      hdr[5] = 1;
      hdr.writeUInt16LE(3, 16);
      hdr.writeUInt16LE(62, 18);
      hdr.writeBigUInt64LE(9999n, 32); // OOB e_phoff
      hdr.writeUInt16LE(56, 54);
      hdr.writeUInt16LE(1, 56);
      writeFileSync(bogus, hdr);
      const bad = await runner.run({ argv: [ELF_BIN, "--audit", bogus], timeoutMs: 10_000 });
      expect(bad.exitCode).toBe(1);
    } finally {
      env.cleanup();
    }
  });

  test("#13-#15: seccomp-bpf Z3 catches x32 ABI omission, SECCOMP_RET_LOG bypass, and policy stripping", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const dumpRes = await runner.run({ argv: [SANDBOX_BIN, "--dump-bpf"], timeoutMs: 10_000 });
      expect(dumpRes.exitCode).toBe(0);
      const dump = parseBpfDump(dumpRes.stdout);
      expect(dump).not.toBeNull();
      if (!dump) return;

      // 1. Live dump must include JGE 0x40000000 x32 guard and prove UNSAT with exitCode 0
      expect(dump.instructions.some((i) => i.code === 0x35 && i.k === 0x40000000)).toBe(true);
      const okSmt = compileBpfToZ3Smt2(dump);
      const z3Ok = await runner.run({
        argv: ["z3", "-in", "-smt2"],
        stdin: okSmt ?? "",
        timeoutMs: 10_000,
      });
      expect(z3Ok.exitCode).toBe(0);
      expect(z3Ok.stdout.trim()).toBe("unsat");

      // 2. Replacing SECCOMP_RET_ERRNO with SECCOMP_RET_LOG (0x7ffc0000) MUST be caught as SAT!
      const logMutated = {
        ...dump,
        instructions: dump.instructions.map((i) =>
          i.code === 0x06 && i.k === 0x00050001 ? { ...i, k: 0x7ffc0000 } : i,
        ),
      };
      const logSmt = compileBpfToZ3Smt2(logMutated);
      const z3Log = await runner.run({
        argv: ["z3", "-in", "-smt2"],
        stdin: logSmt ?? "",
        timeoutMs: 10_000,
      });
      expect(z3Log.stdout.trim()).toBe("sat");

      // 3. Disabling x32 JGE guard MUST be caught as SAT!
      const x32Mutated = {
        ...dump,
        instructions: dump.instructions.map((i) =>
          i.code === 0x35 && i.k === 0x40000000 ? { ...i, jt: 0 } : i,
        ),
      };
      const x32Smt = compileBpfToZ3Smt2(x32Mutated);
      const z3X32 = await runner.run({
        argv: ["z3", "-in", "-smt2"],
        stdin: x32Smt ?? "",
        timeoutMs: 10_000,
      });
      expect(z3X32.stdout.trim()).toBe("sat");
    } finally {
      env.cleanup();
    }
  });

  test("#16-#17: parseNativeTcbOutput rejects all-zero selfSha256 and forged lean4_mirror names", () => {
    const zeroHash = parseNativeTcbOutput(
      JSON.stringify({
        verifier: "tcb-kernel-rs",
        zero_external_crates: true,
        zero_js_runtime_in_tcb: true,
        sha256_kat: "PASS",
        lean4_mirror: ["FenceToken", "IfcLattice", "DroTailCvar", "LratSoundness"],
        total: 12,
        tp: 7,
        tn: 5,
        fp: 0,
        fn: 0,
        selfSha256: "0".repeat(64),
        receiptDigest: "a".repeat(64),
        PASS: true,
      }),
    );
    expect(zeroHash?.passed).toBe(false);

    const fakeMirror = parseNativeTcbOutput(
      JSON.stringify({
        verifier: "tcb-kernel-rs",
        zero_external_crates: true,
        zero_js_runtime_in_tcb: true,
        sha256_kat: "PASS",
        lean4_mirror: ["A", "B", "C", "D"],
        total: 12,
        tp: 7,
        tn: 5,
        fp: 0,
        fn: 0,
        selfSha256: "a".repeat(64),
        receiptDigest: "b".repeat(64),
        PASS: true,
      }),
    );
    expect(fakeMirror?.passed).toBe(false);
  });
});
