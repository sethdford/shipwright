import { runProve } from "../../contexts/quality";
import type { Command } from "../command";

export const proveCommand: Command = {
  name: "prove",
  aliases: [],
  summary:
    "Multi-backend formal verification station (Z3 SMT-LIB2, Rattle/AnTT, Rust Dual-Kernel & LRAT)",
  usage:
    "shipwright prove [dual-kernel [--self-test|--lrat-demo|--export FILE]] [--backend auto|z3|rattle] [--preset all|durability-fencing|budget-cap|trust-tier] [--file PATH] [--synthesize FILE] [--audit-diff PATCH] [--contracts-only] [--out PATH] [--json]",
  run(args, ctx) {
    return runProve(args, ctx.workspace(), ctx.io);
  },
};
