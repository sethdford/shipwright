import { describe, expect, test } from "bun:test";
import {
  parseBitVecMallocWitness,
  polyglotFindingsToSarifInputs,
  scanPolyglotSource,
} from "./polyglot-specguard";
import { buildSarifLog } from "./sarif";

describe("SpecGuard Pro Polyglot Scanner + SARIF 2.1.0 (ai-research v15.0)", () => {
  test("detects Rust Kani/Verus vacuity & unsafe transmute while ignoring comments", () => {
    const src = [
      "// kani::assume(false) inside comment must be ignored",
      "fn bad() {",
      "  kani::assume(false);",
      "  let _x: u64 = unsafe { std::mem::transmute(1i64) };",
      "}",
    ].join("\n");
    const findings = scanPolyglotSource("src/lib.rs", src);
    expect(findings.map((f) => f.ruleId)).toEqual(["SG-RUST-001", "SG-RUST-002"]);
    expect(findings[0]?.line).toBe(3);
  });

  test("detects C unchecked malloc(n * sz) wraparound and attaches Z3 BitVec64 witness", () => {
    const src = "void* alloc(size_t n, size_t sz) { return malloc(n * sz); }\n";
    const witness = parseBitVecMallocWitness(
      "sat\n((n #x8000000000000001) (elem_size #x0000000000000002) (prod #x0000000000000002))\n",
    );
    expect(witness).toContain("truncated malloc=2B");
    const findings = scanPolyglotSource("buf.c", src, { cMallocZ3Witness: witness });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.ruleId).toBe("SG-C-003");
    expect(findings[0]?.z3Witness).toContain("truncated malloc=2B");
  });

  test("detects Solidity CEI reentrancy, tx.origin, and Foundry vm.assume(false)", () => {
    const src = [
      "function withdraw(uint amt) external {",
      "  require(tx.origin == owner);",
      '  (bool ok,) = msg.sender.call{value: amt}("");',
      "  balances[msg.sender] -= amt;",
      "}",
    ].join("\n");
    const findings = scanPolyglotSource("Vault.sol", src);
    expect(findings.map((f) => f.ruleId)).toEqual(["SG-SOL-002", "SG-SOL-005"]);
  });

  test("detects Lean 4 native_decide/sorry and Rattle requires { false } vacuity", () => {
    const lean = "theorem t (h : False) : True := by sorry\n";
    expect(scanPolyglotSource("T.lean", lean).map((f) => f.ruleId)).toEqual([
      "SG-LEAN-001",
      "SG-LEAN-002",
    ]);
    const rattle = "fn f() requires { false } ensures { true } {}\n";
    expect(scanPolyglotSource("lib.rt", rattle).map((f) => f.ruleId)).toEqual([
      "SG-RATTLE-001",
      "SG-RATTLE-002",
    ]);
  });

  test("emits valid OASIS SARIF 2.1.0 JSON for GitHub Code Scanning", () => {
    const findings = scanPolyglotSource(
      "Vault.sol",
      "function f() { require(tx.origin == msg.sender); }\n",
    );
    const sarif = buildSarifLog(
      "Shipwright SpecGuard Pro",
      polyglotFindingsToSarifInputs(findings),
    );
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0]?.tool.driver.name).toBe("Shipwright SpecGuard Pro");
    expect(sarif.runs[0]?.results[0]?.ruleId).toBe("SG-SOL-002");
    expect(sarif.runs[0]?.results[0]?.level).toBe("error");
    expect(sarif.runs[0]?.results[0]?.locations[0]?.physicalLocation.artifactLocation.uri).toBe(
      "Vault.sol",
    );
  });
});
