import { describe, expect, test } from "bun:test";
import {
  compileEnvelopeSoundnessSmt2,
  compileIfcNonInterferenceSmt2,
  DEFAULT_PURPOSE_POLICY,
} from "../../contexts/governance";
import { compileSpecToVir, lowerVirToSmt2 } from "../../contexts/planning";

describe("v12.0 Live Z3 Proofs — VIR, Purpose-IFC & Assurance Envelopes (ADR-0037)", () => {
  test("live z3 proves consistent VIR sat and contradictory VIR unsat with exact unsat-core", () => {
    const which = Bun.spawnSync(["which", "z3"]);
    if (which.exitCode !== 0) return;

    const okSmt = lowerVirToSmt2(compileSpecToVir("Invariant: x >= 1\nInvariant: x <= 5"));
    const okRun = Bun.spawnSync(["z3", "-in"], { stdin: Buffer.from(okSmt) });
    expect(okRun.stdout.toString().trim().split("\n")[0]).toBe("sat");

    const badSmt = lowerVirToSmt2(compileSpecToVir("Invariant: x >= 10\nInvariant: x <= 3"));
    const badRun = Bun.spawnSync(["z3", "-in"], { stdin: Buffer.from(badSmt) });
    const badOut = badRun.stdout.toString();
    expect(badOut).toContain("unsat");
    expect(badOut).toContain("VIR-001");
    expect(badOut).toContain("VIR-002");
  });

  test("live z3 proves Purpose-Compiled IFC Non-Interference unsat (PROVED_NON_INTERFERENT)", () => {
    const which = Bun.spawnSync(["which", "z3"]);
    if (which.exitCode !== 0) return;
    const smt = compileIfcNonInterferenceSmt2(DEFAULT_PURPOSE_POLICY);
    const run = Bun.spawnSync(["z3", "-in"], { stdin: Buffer.from(smt) });
    expect(run.stdout.toString().trim()).toBe("unsat");
  });

  test("live z3 proves Pre-Flight Assurance Envelope Soundness unsat (PROVED_ENVELOPE_SOUND)", () => {
    const which = Bun.spawnSync(["which", "z3"]);
    if (which.exitCode !== 0) return;
    const smt = compileEnvelopeSoundnessSmt2();
    const run = Bun.spawnSync(["z3", "-in"], { stdin: Buffer.from(smt) });
    expect(run.stdout.toString().trim()).toBe("unsat");
  });
});
