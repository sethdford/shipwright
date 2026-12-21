import { describe, expect, test } from "bun:test";
import {
  classifyStatementProbe,
  compileStatementProbeSmt2,
  parseSmtOutcome,
} from "../../contexts/planning";
import { parseDualKernelSelfTestOutput } from "../../contexts/quality";
import { BunProcessRunner } from "../process/bun-process-runner";

const runner = new BunProcessRunner();

async function runRealZ3(smt2: string) {
  const res = await runner.run({
    argv: ["z3", "-in"],
    stdin: smt2,
    timeoutMs: 15_000,
  });
  return parseSmtOutcome(res.stdout, res.exitCode, res.timedOut);
}

describe("v13.0 live formal proofs (non-mocked Z3 & Rust dual-kernel)", () => {
  test("real Z3 #probe distinguishes NON_TRIVIAL, VACUOUS, TRIVIAL, and REFUTED contracts", async () => {
    const probeOne = async (spec: string) => {
      const q = compileStatementProbeSmt2(spec);
      const [antecedent, goalWithAntecedent, negatedGoalWithAntecedent] = await Promise.all([
        runRealZ3(q.antecedentSatSmt2),
        runRealZ3(q.goalSatSmt2),
        runRealZ3(q.negationSatSmt2),
      ]);
      return classifyStatementProbe({
        preconditionCount: q.preconditionCount,
        goalCount: q.goalCount,
        antecedent,
        goalWithAntecedent,
        negatedGoalWithAntecedent,
      });
    };

    const nonTrivial = await probeOne(
      "Precondition: retries >= 0\nPrecondition: retries <= 5\nPostcondition: retries <= 3",
    );
    expect(nonTrivial.verdict).toBe("NON_TRIVIAL");
    expect(nonTrivial.sound).toBe(true);

    const vacuous = await probeOne(
      "Precondition: retries >= 10\nPrecondition: retries <= 2\nPostcondition: budget >= 0",
    );
    expect(vacuous.verdict).toBe("VACUOUS");
    expect(vacuous.sound).toBe(false);

    const trivial = await probeOne("Precondition: retries >= 5\nPostcondition: retries >= 0");
    expect(trivial.verdict).toBe("TRIVIAL");
    expect(trivial.sound).toBe(false);

    const refuted = await probeOne("Precondition: retries >= 5\nPostcondition: retries <= 2");
    expect(refuted.verdict).toBe("REFUTED");
    expect(refuted.sound).toBe(false);
  });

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
