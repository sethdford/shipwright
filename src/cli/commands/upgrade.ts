import { runUpgrade } from "../../contexts/platform";
import type { Command } from "../command";

export const upgradeCommand: Command = {
  name: "upgrade",
  aliases: [],
  summary: "Detect and apply Shipwright updates from a repository checkout",
  usage: "shipwright upgrade [--repo-path <dir>] [--apply]",
  subcommands: ["help"],
  run(args, ctx) {
    return runUpgrade(args, ctx.workspace(), ctx.io);
  },
};
