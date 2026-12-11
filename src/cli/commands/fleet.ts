import { runFleetCommand } from "../../contexts/orchestration";
import type { Command } from "../command";

export const fleetCommand: Command = {
  name: "fleet",
  aliases: [],
  summary: "Multi-repo daemon orchestration, dashboard, and aggregate metrics",
  usage: "shipwright fleet <start|stop|status|metrics|discover|init|help> [--config path]",
  async run(args, ctx) {
    return runFleetCommand(args, ctx.fleet(), ctx.io);
  },
};
