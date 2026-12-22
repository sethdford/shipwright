import { runChangelog } from "../../contexts/platform";
import type { Command } from "../command";

export const changelogCommand: Command = {
  name: "changelog",
  aliases: [],
  summary: "Generate release notes and recommend semantic version bumps",
  usage:
    "shipwright changelog <generate|preview|version|migrate|formats|help> [--format markdown|json|github]",
  run(args, ctx) {
    return runChangelog(args, ctx.workspace(), ctx.io);
  },
};
