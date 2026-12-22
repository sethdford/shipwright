import { runRemote } from "../../contexts/orchestration";
import type { Command, CommandContext } from "../command";

export const remoteCommand: Command = {
  name: "remote",
  aliases: [],
  summary: "Register, monitor, and deploy Shipwright across remote machines",
  usage: "shipwright remote <add|remove|list|status|deploy|help> [options]",
  moreFlags: ["--json"],
  async run(args: readonly string[], ctx: CommandContext): Promise<number> {
    return runRemote(args, ctx.remote(), ctx.io, ctx.version);
  },
};
