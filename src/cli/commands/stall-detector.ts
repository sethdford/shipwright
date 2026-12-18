/** Thin CLI command for `shipwright stall-detector`. */
import { runStallDetector } from "../../contexts/observability";
import type { Command } from "../command";

export const stallDetectorCommand: Command = {
  name: "stall-detector",
  aliases: [],
  summary: "Detect stalled pipeline heartbeats and abort stuck worker runs",
  usage: "shipwright stall-detector <check|watch|abort|status|config|help> [args]",
  run(args, ctx) {
    return runStallDetector(args, ctx.workspace(), {
      out: (line) => ctx.io.out(`${line}\n`),
      err: (line) => ctx.io.err(`${line}\n`),
    });
  },
};
