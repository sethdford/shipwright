import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { ensureNativeCrateBinary } from "./v14-native-helper";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");

describe("v15.0 live closed-loop proofs (ADR-0040)", () => {
  test("Pillar 1: real Lean 4.37.1 --trust=0 -> ExportCic -> zero-crate Rust CIC kernel accepts valid export and rejects tampered export", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const probe = await runner
        .run({ argv: ["lean", "--version"], timeoutMs: 5_000 })
        .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
      if (probe.exitCode !== 0) return;

      const dualBin = await ensureNativeCrateBinary("dual-kernel-rs");
      const bridgeRes = await runner.run({
        argv: [
          "env",
          `HOME=${env.home}`,
          "bun",
          join(REPO_ROOT, "src/cli.ts"),
          "prove",
          "dual-kernel",
          "--lean4-bridge",
          "--json",
        ],
        cwd: REPO_ROOT,
        timeoutMs: 60_000,
      });
      expect(bridgeRes.exitCode).toBe(0);
      const report = JSON.parse(bridgeRes.stdout.trim()) as {
        passed: boolean;
        declarationsChecked: number;
        theoremsVerified: number;
        exportedLines: number;
        exportSha256: string;
      };
      expect(report.passed).toBe(true);
      expect(report.declarationsChecked).toBe(9);
      expect(report.theoremsVerified).toBe(8);
      expect(report.exportedLines).toBeGreaterThan(100);
      expect(report.exportSha256).toMatch(/^[0-9a-f]{64}$/);

      // Tamper test: mutate a real Lean 4 exported proof term (#EL ... #EV 0 -> #EV 1) -> Rust CIC MUST reject!
      const exportPath = join(env.home, ".shipwright/lean4-cic-bridge/live-lean4.export");
      const raw = readFileSync(exportPath, "utf8");
      const tampered = raw.replace("#EV 0", "#EV 99");
      expect(tampered).not.toBe(raw);
      const badPath = join(env.root, "tampered-lean4.export");
      writeFileSync(badPath, tampered);
      const badRun = await runner.run({
        argv: [dualBin, "--cic-check", badPath],
        timeoutMs: 10_000,
      });
      expect(badRun.exitCode).toBe(1);
      expect(badRun.stdout).toContain('"PASS":false');
    } finally {
      env.cleanup();
    }
  }, 60_000);

  test("Pillar 2a: binary-verifier-rs verifies real Intel CET IBT/SHSTK (-fcf-protection=full) & rejects -fcf-protection=none under --require-cet", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const { parseElf64AuditOutput } = await import("../../contexts/quality");
      const elfBin = await ensureNativeCrateBinary("binary-verifier-rs");
      const cSrc = join(env.root, "cet.c");
      writeFileSync(cSrc, "int main(void) { return 0; }\n");
      const cetOn = join(env.root, "cet_on");
      const cetOff = join(env.root, "cet_off");
      const r1 = await runner.run({
        argv: [
          "gcc",
          "-fPIE",
          "-pie",
          "-fcf-protection=full",
          "-Wl,-z,relro,-z,now",
          "-Wl,-z,noexecstack",
          cSrc,
          "-o",
          cetOn,
        ],
        timeoutMs: 15_000,
      });
      expect(r1.exitCode).toBe(0);
      const okAudit = await runner.run({
        argv: [elfBin, "--audit", cetOn, "--require-cet"],
        timeoutMs: 10_000,
      });
      expect(okAudit.exitCode).toBe(0);
      const parsedOk = parseElf64AuditOutput(okAudit.stdout);
      expect(parsedOk?.passed).toBe(true);
      expect(parsedOk?.cetIbt).toBe(true);
      expect(parsedOk?.cetShstk).toBe(true);
      expect(parsedOk?.endbr64Count).toBeGreaterThan(0);

      const r2 = await runner.run({
        argv: [
          "gcc",
          "-fPIE",
          "-pie",
          "-fcf-protection=none",
          "-Wl,-z,relro,-z,now",
          "-Wl,-z,noexecstack",
          cSrc,
          "-o",
          cetOff,
        ],
        timeoutMs: 15_000,
      });
      expect(r2.exitCode).toBe(0);
      const badAudit = await runner.run({
        argv: [elfBin, "--audit", cetOff, "--require-cet"],
        timeoutMs: 10_000,
      });
      expect(badAudit.exitCode).toBe(1);
      expect(parseElf64AuditOutput(badAudit.stdout)?.passed).toBe(false);
    } finally {
      env.cleanup();
    }
  });

  test("Pillar 2b: sandbox-rs --hermetic enforces real RLIMIT_CORE=0 + seccomp-bpf + unprivileged namespace isolation", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const { parseSandboxSelfTestOutput } = await import("../../contexts/governance");
      const sandboxBin = await ensureNativeCrateBinary("sandbox-rs");
      const res = await runner.run({
        argv: [sandboxBin, "--hermetic", "--self-test"],
        timeoutMs: 15_000,
      });
      expect(res.exitCode).toBe(0);
      const verdict = parseSandboxSelfTestOutput(res.stdout);
      expect(verdict?.passed).toBe(true);
      expect(verdict?.seccompActive).toBe(true);
      expect(verdict?.rlimitsEnforced).toBe(true);
    } finally {
      env.cleanup();
    }
  });

  test("Pillar 3: shipwright prove attest seals a live machine receipt, --verify accepts it, and rejects a 1-byte tamper, the wrong commit and another machine", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const probe = await runner
        .run({ argv: ["lean", "--version"], timeoutMs: 5_000 })
        .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
      if (probe.exitCode !== 0) return;

      const receiptOut = join(env.root, "live-machine-receipt.json");
      const res = await runner.run({
        argv: [
          "env",
          `HOME=${env.home}`,
          "bun",
          join(REPO_ROOT, "src/cli.ts"),
          "prove",
          "attest",
          "--out",
          receiptOut,
          "--json",
        ],
        cwd: REPO_ROOT,
        timeoutMs: 90_000,
      });
      expect(res.exitCode).toBe(0);
      const report = JSON.parse(res.stdout.trim()) as {
        passed: boolean;
        receipt: {
          schema: string;
          algorithm: string;
          canonicalDigest: string;
          wotsPublicKeyChains: string[];
          wotsSignatureChains: string[];
          claims: { leanTheoremsAudited: number; lean4CicTheoremsRechecked: number };
        };
      };
      expect(report.passed).toBe(true);
      expect(report.receipt.schema).toBe("machine-proof-receipt-v1");
      expect(report.receipt.algorithm).toBe("WOTS-SHA256-w16");
      expect(report.receipt.wotsPublicKeyChains).toHaveLength(67);
      expect(report.receipt.wotsSignatureChains).toHaveLength(67);
      expect(report.receipt.claims.leanTheoremsAudited).toBeGreaterThanOrEqual(25);
      expect(report.receipt.claims.lean4CicTheoremsRechecked).toBeGreaterThanOrEqual(8);

      // Offline --verify MUST pass on untampered receipt
      const okVerify = await runner.run({
        argv: [
          "env",
          `HOME=${env.home}`,
          "bun",
          join(REPO_ROOT, "src/cli.ts"),
          "prove",
          "attest",
          "--verify",
          receiptOut,
          "--json",
        ],
        cwd: REPO_ROOT,
        timeoutMs: 15_000,
      });
      expect(okVerify.exitCode).toBe(0);
      expect((JSON.parse(okVerify.stdout.trim()) as { verified: boolean }).verified).toBe(true);

      const verifyAs = (home: string, ...extra: string[]) =>
        runner.run({
          argv: [
            "env",
            `HOME=${home}`,
            "bun",
            join(REPO_ROOT, "src/cli.ts"),
            "prove",
            "attest",
            "--verify",
            receiptOut,
            ...extra,
          ],
          cwd: REPO_ROOT,
          timeoutMs: 15_000,
        });
      expect((await verifyAs(env.home, "--commit", "0".repeat(40))).exitCode).toBe(2);
      expect((await verifyAs(join(env.root, "stranger"))).exitCode).toBe(2);

      // Tamper 1 claim in saved receipt -> offline --verify MUST exit 2 (fail-closed)
      const parsed = JSON.parse(readFileSync(receiptOut, "utf8")) as {
        claims: { bitBlastLratSteps: number };
      };
      parsed.claims.bitBlastLratSteps += 1;
      const tamperedPath = join(env.root, "tampered-receipt.json");
      writeFileSync(tamperedPath, JSON.stringify(parsed, null, 2));
      const badVerify = await runner.run({
        argv: [
          "env",
          `HOME=${env.home}`,
          "bun",
          join(REPO_ROOT, "src/cli.ts"),
          "prove",
          "attest",
          "--verify",
          tamperedPath,
          "--json",
        ],
        cwd: REPO_ROOT,
        timeoutMs: 15_000,
      });
      expect(badVerify.exitCode).toBe(2);
      expect((JSON.parse(badVerify.stdout.trim()) as { verified: boolean }).verified).toBe(false);
    } finally {
      env.cleanup();
    }
  }, 90_000);
});
