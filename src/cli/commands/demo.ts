/** Thin CLI command for `shipwright demo`. */
import { runDemo } from "../../contexts/platform";
import type { Command } from "../command";

export const demoCommand: Command = {
  name: "demo",
  aliases: [],
  summary:
    "Zero-setup live E2E proof of Shipwright v8.0 (16 live proofs: Z3, PCC, PASAC, SGVR, SWE-EVO, Hybrid PQ)",
  usage: "shipwright demo [--json] [--help]",
  run(args, ctx) {
    return runDemo(args, ctx.workspace(), ctx.io);
  },
};
