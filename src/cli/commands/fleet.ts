import { runFleet } from "../../contexts/orchestration";
import type { Command, CommandContext } from "../command";

export const fleetCommand: Command = {
  name: "fleet",
  aliases: [],
  summary: "Orchestrate Shipwright daemons and DORA metrics across multiple repositories",
  usage: "shipwright fleet <start|stop|status|metrics|discover|init|help> [options]",
  async run(args: readonly string[], ctx: CommandContext): Promise<number> {
    return runFleet(args, ctx.fleet(), ctx.io, ctx.version);
  },
};
