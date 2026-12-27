import { expect, test } from "bun:test";
import { crateRoots, newFindings, saysNoStd, specialLanguage } from "./special-sources";

test("contracts and hardware count by their ending, and tests and vendored code do not", () => {
  const paths = ["contracts/Vault.sol", "rtl/alu.sv", "rtl/lib/fifo.v", "src/main.rs", "src/a.ts"];
  expect(paths.map(specialLanguage)).toEqual([
    "solidity",
    "verilog",
    "verilog",
    "rust-nostd",
    null,
  ]);
  const left = ["test/Vault.t.sol", "lib/openzeppelin/ERC20.sol", "tb/alu.sv", "rtl/alu_tb.sv"];
  expect(left.map(specialLanguage)).toEqual([null, null, null, null]);
});

test("a crate is firmware when it, or its root, says no_std", () => {
  expect(crateRoots("fw/src/drivers/uart.rs")).toEqual([
    "fw/src/drivers/uart.rs",
    "fw/src/lib.rs",
    "fw/src/main.rs",
  ]);
  expect(saysNoStd("//! Driver\n#![no_std]\n")).toBe(true);
  expect(saysNoStd("#![cfg_attr(not(test), no_std)]")).toBe(true);
  expect(saysNoStd("// not #![no_std] any more\nfn main() {}")).toBe(false);
});

test("a finding that the base has too is not the change's fault, but a second one is", () => {
  const bad = "always @(posedge clk) begin q = d; end\n";
  expect(newFindings("a.sv", "verilog", bad, bad)).toEqual([]);
  expect(newFindings("a.sv", "verilog", bad + bad, bad)).toHaveLength(1);
  expect(newFindings("a.sv", "verilog", bad, null)[0]).toStartWith("a.sv: RTL-01");
  expect(newFindings("a.sv", "verilog", null, bad)).toEqual([]);
});
