import { describe, expect, test } from "bun:test";
import { compileSpecToVir, lowerVirToSmt2 } from "../../contexts/planning";

describe("v12.0 Live Z3 Verification IR Proofs (ADR-0037)", () => {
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
});
