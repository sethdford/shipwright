/** Thin CLI command for `shipwright harness` (v9.0 Pillar 2: HarnessTax Profiler & Pruner). */
import { runHarnessCommand } from "../../contexts/intelligence";
import type { Command } from "../command";

export const harnessCommand: Command = {
  name: "harness",
  aliases: [],
  summary:
    "Profile per-run HarnessTax (cache misses, duplicate reads, tool bloat) & auto-prune overhead (v9.0)",
  usage: "shipwright harness <audit|prune> (--file <trace.json> | --demo) [--json]",
  run(args, ctx) {
    return runHarnessCommand(args, ctx.workspace(), ctx.io);
  },
};
