import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDualKernelSelfTestOutput } from "../../contexts/quality";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { ensureNativeCrateBinary } from "./v14-native-helper";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");

describe("v14.0 live proofs — Pillar 1 Rust CIC dependent-type kernel", () => {
  test("compiled dual-kernel-rs passes 27/27 fidelity + 15/15 CIC self-test and rejects forged proofs", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const bin = await ensureNativeCrateBinary("dual-kernel-rs");
      const full = await runner.run({ argv: [bin, "--self-test"], timeoutMs: 15_000 });
      expect(full.exitCode).toBe(0);
      const verdict = parseDualKernelSelfTestOutput(full.stdout);
      expect(verdict?.passed).toBe(true);
      expect(verdict?.cicTotal).toBe(15);
      expect(verdict?.cicTp).toBe(9);
      expect(verdict?.cicTn).toBe(6);
      expect(verdict?.cicFp).toBe(0);
      expect(verdict?.cicFn).toBe(0);

      const validPath = join(env.root, "valid.export");
      writeFileSync(
        validPath,
        [
          "3.0.0",
          "1 #NS 0 ThmId",
          "2 #NS 0 P",
          "3 #NS 0 h",
          "1 #ES 0",
          "2 #EV 0",
          "3 #EV 1",
          "4 #EP 3 #BD 2 3",
          "5 #EP 2 #BD 1 4",
          "6 #EL 3 #BD 2 2",
          "7 #EL 2 #BD 1 6",
          "#THM 1 5 7",
        ].join("\n"),
      );
      const okRun = await runner.run({ argv: [bin, "--cic-check", validPath], timeoutMs: 10_000 });
      expect(okRun.exitCode).toBe(0);
      expect(okRun.stdout).toContain('"PASS":true');

      const forgedPath = join(env.root, "forged.export");
      writeFileSync(
        forgedPath,
        [
          "3.0.0",
          "1 #NS 0 FakeImp",
          "2 #NS 0 x",
          "1 #ES 0",
          "2 #EV 0",
          "3 #EV 1",
          "5 #EP 2 #BD 3 3",
          "6 #EP 2 #BD 1 5",
          "7 #EP 2 #BD 1 6",
          "8 #EL 2 #BD 3 2",
          "9 #EL 2 #BD 1 8",
          "10 #EL 2 #BD 1 9",
          "#THM 1 7 10",
        ].join("\n"),
      );
      const badRun = await runner.run({
        argv: [bin, "--cic-check", forgedPath],
        timeoutMs: 10_000,
      });
      expect(badRun.exitCode).toBe(1);
      expect(badRun.stdout).toContain('"PASS":false');
    } finally {
      env.cleanup();
    }
  });

  test("real Lean 4 kernel proves the theorems about production code and the ShipwrightKernel models with 0 sorryAx", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const probe = await runner
        .run({ argv: ["lean", "--version"], timeoutMs: 5_000 })
        .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
      if (probe.exitCode !== 0) return;

      const oleanDir = join(env.root, "olean");
      const modDir = join(oleanDir, "ShipwrightKernel");
      await runner.run({ argv: ["mkdir", "-p", modDir], timeoutMs: 5_000 });
      const models = ["FenceToken", "IfcLattice", "DroTailCvar", "LratSoundness"];
      for (const mod of ["Core", "CoreTheorems", ...models]) {
        const res = await runner.run({
          argv: [
            "env",
            `LEAN_PATH=${oleanDir}`,
            "lean",
            "-o",
            join(modDir, `${mod}.olean`),
            join(REPO_ROOT, `lean/ShipwrightKernel/${mod}.lean`),
          ],
          timeoutMs: 45_000,
        });
        expect(res.exitCode).toBe(0);
      }
      const verify = await runner.run({
        argv: [
          "env",
          `LEAN_PATH=${oleanDir}`,
          "lean",
          "--trust=0",
          join(REPO_ROOT, "lean/ShipwrightKernel/VerifyAll.lean"),
        ],
        timeoutMs: 45_000,
      });
      expect(verify.exitCode).toBe(0);
      expect(verify.stdout).not.toContain("sorryAx");
      expect(verify.stdout).not.toContain("Lean.ofReduceBool");
      expect(verify.stdout).toContain("CoreTheorems.superseded_worker_is_always_refused");
      expect(verify.stdout).toContain("ShipwrightKernel.FenceToken.stale_fence_always_rejected");
      expect(verify.stdout).toContain("ShipwrightKernel.IfcLattice.non_interference");
      expect(verify.stdout).toContain(
        "ShipwrightKernel.DroTailCvar.dro_ceiling_never_underestimates",
      );
      expect(verify.stdout).toContain(
        "ShipwrightKernel.LratSoundness.complementary_lits_contradict",
      );
    } finally {
      env.cleanup();
    }
  }, 60_000);

  test("live Z3 QF_BV proves all 5 guarded machine-word invariants unsat and catches all 5 unguarded wraps", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const {
        ALL_BITVEC_PRESETS,
        buildBitVecObligation,
        parseZ3BitVecOutput,
        synthesizeBitBlastLratProof,
      } = await import("../../contexts/quality");
      for (const id of ALL_BITVEC_PRESETS) {
        const g = buildBitVecObligation(id, true);
        const gRes = await runner.run({
          argv: ["z3", "-in", "-smt2"],
          stdin: g.smt2,
          timeoutMs: 10_000,
        });
        expect(parseZ3BitVecOutput(id, true, gRes.stdout, gRes.stderr, gRes.exitCode).status).toBe(
          "PROVED_UNSAT",
        );
        const u = buildBitVecObligation(id, false);
        const uRes = await runner.run({
          argv: ["z3", "-in", "-smt2"],
          stdin: u.smt2,
          timeoutMs: 10_000,
        });
        expect(parseZ3BitVecOutput(id, false, uRes.stdout, uRes.stderr, uRes.exitCode).status).toBe(
          "COUNTEREXAMPLE_SAT",
        );
      }
      expect(synthesizeBitBlastLratProof().verified).toBe(true);
    } finally {
      env.cleanup();
    }
  });

  test("binary-verifier-rs passes 6/6 self-test, certifies hardened gcc ELF64, and rejects real -z execstack ELF64", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const { parseBinarySelfTestOutput, parseElf64AuditOutput } = await import(
        "../../contexts/quality"
      );
      const bin = await ensureNativeCrateBinary("binary-verifier-rs");
      const selfRes = await runner.run({ argv: [bin, "--self-test"], timeoutMs: 15_000 });
      expect(selfRes.exitCode).toBe(0);
      expect(parseBinarySelfTestOutput(selfRes.stdout)?.passed).toBe(true);

      const cSrc = join(env.root, "hello.c");
      writeFileSync(cSrc, "int main(void) { return 0; }\n");
      const hardenedElf = join(env.root, "hardened");
      const insecureElf = join(env.root, "insecure");
      const gcc1 = await runner.run({
        argv: [
          "gcc",
          "-fPIE",
          "-pie",
          "-Wl,-z,relro,-z,now",
          "-Wl,-z,noexecstack",
          cSrc,
          "-o",
          hardenedElf,
        ],
        timeoutMs: 15_000,
      });
      expect(gcc1.exitCode).toBe(0);
      const okAudit = await runner.run({ argv: [bin, "--audit", hardenedElf], timeoutMs: 10_000 });
      expect(okAudit.exitCode).toBe(0);
      const parsedOk = parseElf64AuditOutput(okAudit.stdout);
      expect(parsedOk?.passed).toBe(true);
      expect(parsedOk?.pie).toBe(true);
      expect(parsedOk?.nxStack).toBe(true);
      expect(parsedOk?.fullRelro).toBe(true);

      const gcc2 = await runner.run({
        argv: ["gcc", "-fPIE", "-pie", "-Wl,-z,execstack", cSrc, "-o", insecureElf],
        timeoutMs: 15_000,
      });
      expect(gcc2.exitCode).toBe(0);
      const badAudit = await runner.run({ argv: [bin, "--audit", insecureElf], timeoutMs: 10_000 });
      expect(badAudit.exitCode).toBe(1);
      const parsedBad = parseElf64AuditOutput(badAudit.stdout);
      expect(parsedBad?.passed).toBe(false);
      expect(parsedBad?.nxStack).toBe(false);
    } finally {
      env.cleanup();
    }
  });

  test("sandbox-rs enforces real Linux seccomp-bpf kernel denies & Z3 QF_BV proves exact BPF bytecode leak-free", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const { compileBpfToZ3Smt2, parseBpfDump, parseSandboxSelfTestOutput } = await import(
        "../../contexts/governance"
      );
      const bin = await ensureNativeCrateBinary("sandbox-rs");
      const selfRes = await runner.run({ argv: [bin, "--self-test"], timeoutMs: 15_000 });
      expect(selfRes.exitCode).toBe(0);
      const kernel = parseSandboxSelfTestOutput(selfRes.stdout);
      expect(kernel?.passed).toBe(true);
      expect(kernel?.seccompActive).toBe(true);
      expect(kernel?.blockedAfInet).toBe(true);
      expect(kernel?.blockedPtrace).toBe(true);
      expect(kernel?.allowedFileWork).toBe(true);

      const dumpRes = await runner.run({ argv: [bin, "--dump-bpf"], timeoutMs: 10_000 });
      expect(dumpRes.exitCode).toBe(0);
      const dump = parseBpfDump(dumpRes.stdout);
      expect(dump).not.toBeNull();
      const smt = dump ? compileBpfToZ3Smt2(dump) : null;
      expect(smt).not.toBeNull();
      const z3Ok = await runner.run({
        argv: ["z3", "-in", "-smt2"],
        stdin: smt ?? "",
        timeoutMs: 10_000,
      });
      expect(z3Ok.stdout.trim().startsWith("unsat")).toBe(true);

      // Mutate ptrace (101) BPF jump so jt=0 -> Z3 MUST catch the bypass (sat)!
      if (dump) {
        const mutated = {
          ...dump,
          instructions: dump.instructions.map((ins) =>
            ins.code === 0x15 && ins.k === 101 ? { ...ins, jt: 0 } : ins,
          ),
        };
        const badSmt = compileBpfToZ3Smt2(mutated);
        const z3Bad = await runner.run({
          argv: ["z3", "-in", "-smt2"],
          stdin: badSmt ?? "",
          timeoutMs: 10_000,
        });
        expect(z3Bad.stdout.trim().startsWith("sat")).toBe(true);
      }
    } finally {
      env.cleanup();
    }
  });

  test("tcb-kernel-rs runs inside seccomp-bpf sandbox, passes 12/12 checks, and cross-attests bit-for-bit via binary-verifier-rs", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const { parseElf64AuditOutput, parseNativeTcbOutput, verifyTcbBinaryAttestation } =
        await import("../../contexts/quality");
      const sandboxBin = await ensureNativeCrateBinary("sandbox-rs");
      const tcbBin = await ensureNativeCrateBinary("tcb-kernel-rs");
      const elfBin = await ensureNativeCrateBinary("binary-verifier-rs");

      const elfRun = await runner.run({
        argv: [elfBin, "--audit", tcbBin, "--forbid-raw-syscalls"],
        timeoutMs: 15_000,
      });
      expect(elfRun.exitCode).toBe(0);
      const elf = parseElf64AuditOutput(elfRun.stdout);
      expect(elf?.passed).toBe(true);

      const tcbRun = await runner.run({
        argv: [sandboxBin, "--exec", "--", tcbBin, "--self-test"],
        timeoutMs: 15_000,
      });
      expect(tcbRun.exitCode).toBe(0);
      const tcb = parseNativeTcbOutput(tcbRun.stdout);
      expect(tcb?.passed).toBe(true);
      expect(tcb?.total).toBe(12);
      expect(tcb?.zeroJsRuntimeInTcb).toBe(true);
      expect(verifyTcbBinaryAttestation(tcb, elf).attested).toBe(true);
    } finally {
      env.cleanup();
    }
  });
});
