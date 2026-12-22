import { runProve } from "../../contexts/quality";
import type { Command } from "../command";

export const proveCommand: Command = {
  name: "prove",
  aliases: [],
  summary:
    "Multi-backend formal verification station (Z3 SMT-LIB2, Rattle/AnTT, Rust Dual-Kernel & LRAT)",
  usage:
    "shipwright prove [dual-kernel [--self-test|--lrat-demo|--export FILE]] [--backend auto|z3|rattle] [--preset all|durability-fencing|budget-cap|trust-tier] [--file PATH] [--synthesize FILE] [--audit-diff PATCH] [--contracts-only] [--out PATH] [--json]",
  moreFlags: [
    "--unguarded",
    "--forbid-raw-syscalls",
    "--require-cet",
    "--lean4-bridge",
    "--cic-check <file>",
    "--cic-self-test",
    "--hermetic",
    "--verify <receipt>",
    "--commit <sha>",
    "--target <bazel target>",
    "--cve <id>",
    "--polyglot <file>",
    "--sarif <path>",
    "--spec-lock <path>",
  ],
  run(args, ctx) {
    return runProve(args, ctx.workspace(), ctx.io);
  },
};
