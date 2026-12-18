import { runLaunchd } from "../../contexts/orchestration";
import type { Command, CommandContext } from "../command";

export const launchdCommand: Command = {
  name: "launchd",
  aliases: [],
  summary: "Manage auto-start services via macOS launchd or Linux systemd",
  usage: "shipwright launchd <install|uninstall|status|logs|help>",
  async run(args: readonly string[], ctx: CommandContext): Promise<number> {
    return runLaunchd(args, ctx.supervisor(), ctx.io, ctx.version);
  },
};
