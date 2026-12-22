import { runRelease } from "../../contexts/platform";
import type { Command } from "../command";

export const releaseCommand: Command = {
  name: "release",
  aliases: [],
  summary: "Release train automation — status, changelog, tag",
  usage: "shipwright release <status|prepare|changelog|tag|help> [options]",
  needs: {
    tag: ["<version>"],
  },
  notBuilt: {
    publish:
      "Run `shipwright release tag <version>`, push the tag, then `gh release create <version>`.",
  },
  run(args, ctx) {
    return runRelease(args, ctx.workspace(), ctx.io);
  },
};
