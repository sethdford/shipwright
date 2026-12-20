/** Thin CLI command for `shipwright spec` (v7.0 Pillar 1). */
import { runSpecCompile } from "../../contexts/planning";
import type { Command } from "../command";

export const specCommand: Command = {
  name: "spec",
  aliases: [],
  summary:
    "Compile natural-language specs into REQ-NNN atoms and prove Z3 consistency & diffs (v7.0)",
  usage:
    "shipwright spec <compile|check|diff> --file <spec.md> | --base <old.md> --head <new.md> [--json]",
  run(args, ctx) {
    return runSpecCompile(args, ctx.workspace(), ctx.io);
  },
};
