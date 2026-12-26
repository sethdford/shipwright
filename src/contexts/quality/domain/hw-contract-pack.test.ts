import { describe, expect, test } from "bun:test";
import { type TargetLanguage, verifyHwOrContractArtifact } from "./hw-contract-pack";

const findings = (language: TargetLanguage, source: string) =>
  verifyHwOrContractArtifact({ filePath: "a", language, source }).findings.join("\n");

describe("a Solidity state change after an external call", () => {
  const afterCall = (code: string) =>
    findings("solidity", `function f() { msg.sender.call{value: x}(""); ${code} }`);

  test.each([
    "total = 0;",
    "balances[msg.sender] -= x;",
    "allowances[owner][spender] -= x;",
    "delete balances[msg.sender];",
  ])("%s is found", (code) => {
    expect(afterCall(code)).toContain("SOL-03");
  });

  test.each(["require(a == b);", "require(a >= b && a != c);", "return;"])("%s is fine", (code) => {
    expect(afterCall(code)).not.toContain("SOL-03");
  });
});

test("each language has its own audit, and an empty artifact never passes", () => {
  expect(findings("verilog", "always_ff @(posedge clk) begin q = d; end")).toContain("RTL-01");
  expect(findings("rust-nostd", "fn f() { x.unwrap(); }")).toContain("FW-02");
  expect(findings("solidity", " ")).toContain("cannot be empty");
});
