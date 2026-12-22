/** Thin CLI command for `shipwright agent-card` (A2A 0.2.0 Agent Card). */
import { buildAgentCard } from "../../contexts/platform";
import { asksForHelp } from "../asks-for-help";
import type { Command } from "../command";

export const agentCardCommand: Command = {
  name: "agent-card",
  aliases: [],
  summary: "Print Shipwright's Linux Foundation A2A Agent Card JSON for multi-agent discovery",
  usage: "shipwright agent-card [--url URL] [--json]",
  subcommands: [],
  async run(args, ctx) {
    if (asksForHelp(args)) {
      ctx.io.out(`Usage: ${this.usage}`);
      return 0;
    }
    let url: string | undefined;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--url" && args[i + 1]) url = args[++i];
    }
    const card = buildAgentCard({ version: ctx.version, url });
    ctx.io.out(`${JSON.stringify(card, null, 2)}\n`);
    return 0;
  },
};
