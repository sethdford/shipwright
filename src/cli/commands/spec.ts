/** Thin CLI command for `shipwright spec` (v7.0 Pillar 1). */
import { runSpecCompile } from "../../contexts/planning";
import type { Command } from "../command";

export const specCommand: Command = {
  name: "spec",
  aliases: [],
  summary:
    "Compile specs into VIR-1 multi-logic proofs, Z3 non-triviality #probe & challenge satisficing (v13.0)",
  usage:
    "shipwright spec <compile|check|diff|vir|challenge|probe> --file <spec.md> [--demo] [--json]",
  run(args, ctx) {
    return runSpecCompile(args, ctx.workspace(), ctx.io);
  },
};
