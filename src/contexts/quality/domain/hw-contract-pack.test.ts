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
    "if (x > 0) { total = 0; }",
    "if (x > 0) total = 0;",
    "count++;",
    "s.paid += 1;",
    "flags <<= 1;",
    "for (uint i = 0; i < 3; i++) total = 0;",
    "if (x > 0) { return; } else total = 0;",
    "++count;",
    "Account storage a = accounts[x]; a.paid = true;",
  ])("%s is found", (code) => {
    expect(afterCall(code)).toContain("SOL-03");
  });

  test.each([
    "require(a == b);",
    "require(a >= b && a != c);",
    "return;",
    "uint left = 1; left -= 1;",
  ])("%s is fine", (code) => {
    expect(afterCall(code)).not.toContain("SOL-03");
  });
});

test("each language has its own audit, and an empty artifact never passes", () => {
  expect(findings("verilog", "always_ff @(posedge clk) begin q = d; end")).toContain("RTL-01");
  expect(findings("rust-nostd", "fn f() { x.unwrap(); }")).toContain("FW-02");
  expect(findings("solidity", " ")).toContain("cannot be empty");
});

describe("code that only looks wrong", () => {
  const send = 'msg.sender.call{value: x}("");';
  test.each([
    ["a write in another function", `function a() { ${send} } function b() { total = 0; }`],
    ["a guarded function", `function a() external nonReentrant { ${send} total = 0; }`],
    [
      "the result of the call",
      `function a() { bool ok; (ok, ) = ${send} require(ok, "x = 1; y = 2;"); }`,
    ],
    ["a returned local", `function a() returns (bool done) { ${send} done = true; }`],
    ["an interface", "interface I { function transfer(address a) external; } uint total = 0;"],
    ["a check for a direct call", "function a() { require(msg.sender == tx.origin); }"],
    ["an owner's delegatecall", "function a() external onlyRole(X) { t.delegatecall(d); }"],
  ])("%s is no finding in Solidity", (_, source) => {
    expect(findings("solidity", source)).toBe("");
  });

  test.each([
    ["an assign after the block", "always_ff @(posedge clk) q <= d;\nassign y = q;"],
    [
      "a loop counter",
      "always_ff @(posedge clk) begin for (int i = 0; i < 4; i++) q[i] <= d[i]; end",
    ],
    ["a comparison", "always @(posedge clk) begin if (a == b) q <= a >= b; else q <= 0; end"],
    [
      "a combinational block",
      "always @(posedge clk) begin q <= n; end always_comb begin n = d; end",
    ],
  ])("%s is no finding in Verilog", (_, source) => {
    expect(findings("verilog", source)).toBe("");
  });

  test("a test module of a Rust crate may panic, and a string is no code", () => {
    const source = 'fn f() { log("x.unwrap()"); }\n#[cfg(test)]\nmod t { fn g() { a.unwrap(); } }';
    expect(findings("rust-nostd", source)).toBe("");
    expect(findings("rust-nostd", "// SAFETY: aligned\nunsafe { p.read() }")).toBe("");
  });
});

test("a finding names its function, and an owner of one function does not guard another", () => {
  const source =
    "function a() external onlyOwner { t.delegatecall(d); } function b() external { t.delegatecall(d); }";
  expect(findings("solidity", source)).toBe(
    "SOL-02: unguarded delegatecall without access control in b",
  );
  const race =
    "always @(posedge clk) begin if (rst) begin q <= 0; end else begin q[0] = d; end end";
  expect(findings("verilog", race)).toContain("to q inside");
  expect(findings("solidity", "function a() { require(tx.origin == owner); }")).toContain("SOL-01");
});

test("long or broken source is read in linear time", () => {
  const started = performance.now();
  for (const text of [
    `function f() { a.call(b); x${"[y]".repeat(20_000)} z`,
    "function f(".repeat(20_000),
  ]) {
    findings("solidity", text);
  }
  expect(performance.now() - started).toBeLessThan(3_000);
});
