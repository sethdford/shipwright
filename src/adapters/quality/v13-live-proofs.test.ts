import { describe, expect, test } from "bun:test";
import { parseDualKernelSelfTestOutput } from "../../contexts/quality";
import { BunProcessRunner } from "../process/bun-process-runner";

const runner = new BunProcessRunner();

describe("v13.0 live formal proofs (non-mocked Z3 & Rust dual-kernel)", () => {
  test("compiled Rust dual-kernel-rs passes 27/27 self-test when cargo is available", async () => {
    const cargo = await runner
      .run({ argv: ["cargo", "--version"], timeoutMs: 5_000 })
      .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
    if (cargo.exitCode !== 0) return;
    const bin = `${process.cwd()}/native/dual-kernel-rs/target/release/dual-kernel-rs`;
    let run = await runner
      .run({ argv: [bin, "--self-test"], timeoutMs: 15_000 })
      .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
    if (run.exitCode !== 0) {
      const build = await runner.run({
        argv: [
          "cargo",
          "build",
          "--release",
          "--manifest-path",
          `${process.cwd()}/native/dual-kernel-rs/Cargo.toml`,
        ],
        timeoutMs: 60_000,
      });
      expect(build.exitCode).toBe(0);
      run = await runner.run({ argv: [bin, "--self-test"], timeoutMs: 15_000 });
    }
    expect(run.exitCode).toBe(0);
    const verdict = parseDualKernelSelfTestOutput(run.stdout);
    expect(verdict).toMatchObject({
      verifier: "dual-kernel-rs",
      zeroExternalCrates: true,
      sha256Kat: "PASS",
      total: 27,
      fp: 0,
      fn: 0,
      passed: true,
    });
  });
});
