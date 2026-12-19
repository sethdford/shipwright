import { runStrategic } from "../../contexts/planning";
import type { Command } from "../command";

export const strategicCommand: Command = {
  name: "strategic",
  aliases: ["strategy"],
  summary: "Autonomous strategic roadmap planner and outcome tracker",
  usage: "shipwright strategic <run|status|outcomes|context|prompt|cooldown|help>",
  run(args, ctx) {
    return runStrategic(args, ctx.workspace(), ctx.io);
  },
};
