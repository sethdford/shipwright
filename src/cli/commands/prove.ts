import { runProve } from "../../contexts/quality";
import type { Command } from "../command";

export const proveCommand: Command = {
  name: "prove",
  aliases: [],
  summary: "Neuro-Symbolic SMT/Z3 formal verification of safety invariants & counterexamples",
  usage:
    "shipwright prove [--preset all|durability-fencing|budget-cap|trust-tier] [--file PATH] [--out PATH] [--json]",
  run(args, ctx) {
    return runProve(args, ctx.workspace(), ctx.io);
  },
};
