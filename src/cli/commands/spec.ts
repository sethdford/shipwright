/** Thin CLI command for `shipwright spec` (v7.0 Pillar 1). */
import { runSpecCompile } from "../../contexts/planning";
import type { Command } from "../command";

export const specCommand: Command = {
  name: "spec",
  aliases: [],
  summary:
    "Compile natural-language specs into REQ-NNN / VIR-1 multi-logic proofs & challenge satisficing (v12.0)",
  usage: "shipwright spec <compile|check|diff|vir|challenge> --file <spec.md> [--demo] [--json]",
  run(args, ctx) {
    return runSpecCompile(args, ctx.workspace(), ctx.io);
  },
};
