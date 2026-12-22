import { runConnect } from "../../contexts/integrations";
import type { Command, CommandContext } from "../command";

export const connectCommand: Command = {
  name: "connect",
  aliases: [],
  summary: "Sync local developer/daemon state to a Shipwright dashboard",
  usage: "shipwright connect <start|stop|status|join|help> [options]",
  moreFlags: ["--developer <name>", "--machine <name>"],
  async run(args: readonly string[], ctx: CommandContext): Promise<number> {
    return runConnect(args, ctx.connect(), ctx.env, ctx.io, ctx.version);
  },
};
