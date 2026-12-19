import { runRelease } from "../../contexts/platform";
import type { Command } from "../command";

export const releaseCommand: Command = {
  name: "release",
  aliases: [],
  summary: "Release train automation — status, changelog, tag, publish",
  usage: "shipwright release <status|prepare|changelog|tag|publish|help> [options]",
  run(args, ctx) {
    return runRelease(args, ctx.workspace(), ctx.io);
  },
};
