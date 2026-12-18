/** Thin CLI command for `shipwright checks` (GitHub Checks API). */
import { parseChecksArgs, runChecks } from "../../contexts/integrations";
import type { Command } from "../command";

export const checksCommand: Command = {
  name: "checks",
  aliases: [],
  summary: "Native GitHub Checks API integration (check runs and annotations)",
  usage:
    "shipwright checks <list|create|update|annotate|complete|pipeline-start|stage-update|available|help> [args]",
  async run(args, ctx) {
    const cmd = parseChecksArgs(args);
    return runChecks(cmd, ctx.checks(), ctx.io, ctx.version);
  },
};
