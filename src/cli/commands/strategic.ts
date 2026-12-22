import { runStrategic } from "../../contexts/planning";
import type { Command } from "../command";

export const strategicCommand: Command = {
  name: "strategic",
  aliases: ["strategy"],
  summary: "Autonomous strategic roadmap planner and outcome tracker",
  usage: "shipwright strategic <status|outcomes|context|prompt|cooldown|parse|help>",
  needs: {
    parse: ["<text>"],
  },
  notBuilt: {
    run: "Use `strategic prompt` and give the text to Claude, then `strategic parse`.",
  },
  run(args, ctx) {
    return runStrategic(args, ctx.workspace(), ctx.io);
  },
};
